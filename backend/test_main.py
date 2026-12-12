import asyncio
import io
import logging
import unittest
from unittest.mock import patch

import main


class MainLifespanWorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_workers_log_startup_and_sweep_counts_and_preserve_intervals(self):
        loop = asyncio.get_running_loop()
        fake_db = object()
        expiry_called = asyncio.Event()
        realtime_called = asyncio.Event()
        sleep_delays = []
        real_sleep = asyncio.sleep

        def fake_expiry_sweep(database):
            if database is not fake_db:
                raise AssertionError("Unexpected database instance")
            loop.call_soon_threadsafe(expiry_called.set)
            return 2

        def fake_realtime_sweep(database):
            if database is not fake_db:
                raise AssertionError("Unexpected database instance")
            loop.call_soon_threadsafe(realtime_called.set)
            return 3

        async def fake_sleep(delay):
            sleep_delays.append(delay)
            if expiry_called.is_set() and realtime_called.is_set():
                await asyncio.Event().wait()
                return
            await real_sleep(0)

        with (
            patch.object(main.firestore, "client", return_value=fake_db) as mock_client,
            patch.object(main, "run_expiry_sweep", side_effect=fake_expiry_sweep) as mock_expiry,
            patch.object(
                main,
                "run_realtime_expiry_sweep",
                side_effect=fake_realtime_sweep,
            ) as mock_realtime,
            patch.object(main.asyncio, "sleep", new=fake_sleep),
            self.assertLogs(main.logger, level="INFO") as logs,
        ):
            async with main.lifespan(main.app):
                await asyncio.wait_for(
                    asyncio.gather(expiry_called.wait(), realtime_called.wait()),
                    timeout=5,
                )

        self.assertGreaterEqual(mock_client.call_count, 2)
        mock_expiry.assert_called_with(fake_db)
        mock_realtime.assert_called_with(fake_db)
        self.assertIn(15, sleep_delays)
        self.assertTrue(any(0 <= delay <= 1 for delay in sleep_delays if delay != 15))

        log_output = "\n".join(logs.output)
        self.assertIn("INFO:app.main:Quiz expiry worker started (interval=15s).", log_output)
        self.assertIn("INFO:app.main:Quiz expiry sweep completed: finalized=2", log_output)
        self.assertIn(
            "INFO:app.main:Realtime quiz progression worker started (interval=1s).",
            log_output,
        )
        self.assertIn(
            "INFO:app.main:Realtime quiz progression sweep completed: advanced=3",
            log_output,
        )
        self.assertFalse(any(record.levelno >= logging.WARNING for record in logs.records))

    async def test_empty_sweeps_log_at_debug_without_warnings(self):
        loop = asyncio.get_running_loop()
        fake_db = object()
        expiry_called = asyncio.Event()
        realtime_called = asyncio.Event()
        real_sleep = asyncio.sleep

        def fake_expiry_sweep(_database):
            loop.call_soon_threadsafe(expiry_called.set)
            return 0

        def fake_realtime_sweep(_database):
            loop.call_soon_threadsafe(realtime_called.set)
            return 0

        async def fake_sleep(_delay):
            if expiry_called.is_set() and realtime_called.is_set():
                await asyncio.Event().wait()
                return
            await real_sleep(0)

        with (
            patch.object(main.firestore, "client", return_value=fake_db),
            patch.object(main, "run_expiry_sweep", side_effect=fake_expiry_sweep),
            patch.object(main, "run_realtime_expiry_sweep", side_effect=fake_realtime_sweep),
            patch.object(main.asyncio, "sleep", new=fake_sleep),
            patch.object(main, "_configure_worker_logger", return_value=main.logger),
            self.assertLogs(main.logger, level="DEBUG") as logs,
        ):
            async with main.lifespan(main.app):
                await asyncio.wait_for(
                    asyncio.gather(expiry_called.wait(), realtime_called.wait()),
                    timeout=5,
                )

        log_output = "\n".join(logs.output)
        self.assertIn("INFO:app.main:Quiz expiry worker started (interval=15s).", log_output)
        self.assertIn(
            "INFO:app.main:Realtime quiz progression worker started (interval=1s).",
            log_output,
        )
        self.assertIn("DEBUG:app.main:Quiz expiry sweep completed: finalized=0", log_output)
        self.assertIn(
            "DEBUG:app.main:Realtime quiz progression sweep completed: advanced=0",
            log_output,
        )
        self.assertFalse(
            any(
                record.levelno == logging.INFO
                and (
                    "Quiz expiry sweep completed: finalized=0" in record.getMessage()
                    or "Realtime quiz progression sweep completed: advanced=0"
                    in record.getMessage()
                )
                for record in logs.records
            )
        )
        self.assertFalse(any(record.levelno >= logging.WARNING for record in logs.records))

    async def test_workers_survive_temporary_firestore_and_sweep_failures(self):
        loop = asyncio.get_running_loop()
        fake_db = object()
        client_calls = 0
        expiry_attempts = 0
        realtime_attempts = 0
        expiry_recovered = asyncio.Event()
        realtime_recovered = asyncio.Event()
        real_sleep = asyncio.sleep

        def flaky_client():
            nonlocal client_calls
            client_calls += 1
            if client_calls <= 2:
                raise RuntimeError("Temporary Firestore client outage")
            return fake_db

        def flaky_expiry_sweep(database):
            nonlocal expiry_attempts
            expiry_attempts += 1
            if expiry_attempts == 1:
                raise RuntimeError("Temporary Firestore query failure")
            if database is not fake_db:
                raise AssertionError("Unexpected database instance")
            loop.call_soon_threadsafe(expiry_recovered.set)
            return 1

        def flaky_realtime_sweep(database):
            nonlocal realtime_attempts
            realtime_attempts += 1
            if realtime_attempts == 1:
                raise RuntimeError("Temporary Firestore query failure")
            if database is not fake_db:
                raise AssertionError("Unexpected database instance")
            loop.call_soon_threadsafe(realtime_recovered.set)
            return 1

        async def fake_sleep(delay):
            if delay == 15 and expiry_recovered.is_set():
                await asyncio.Event().wait()
                return
            if delay != 15 and realtime_recovered.is_set():
                await asyncio.Event().wait()
                return
            await real_sleep(0)

        with (
            patch.object(main.firestore, "client", side_effect=flaky_client),
            patch.object(main, "run_expiry_sweep", side_effect=flaky_expiry_sweep),
            patch.object(main, "run_realtime_expiry_sweep", side_effect=flaky_realtime_sweep),
            patch.object(main.asyncio, "sleep", new=fake_sleep),
            self.assertLogs(main.logger, level="INFO") as logs,
        ):
            async with main.lifespan(main.app):
                await asyncio.wait_for(
                    asyncio.gather(expiry_recovered.wait(), realtime_recovered.wait()),
                    timeout=5,
                )

        self.assertGreaterEqual(expiry_attempts, 2)
        self.assertGreaterEqual(realtime_attempts, 2)
        log_output = "\n".join(logs.output)
        self.assertIn("Quiz expiry sweep failed.", log_output)
        self.assertIn("Realtime quiz progression sweep failed.", log_output)
        self.assertIn("Quiz expiry sweep completed: finalized=1", log_output)
        self.assertIn("Realtime quiz progression sweep completed: advanced=1", log_output)

    def test_worker_logger_uses_uvicorn_handlers_without_duplication(self):
        uvicorn_logger = logging.getLogger("uvicorn")
        original_uvicorn_handlers = list(uvicorn_logger.handlers)
        original_main_handlers = list(main.logger.handlers)
        original_main_propagate = main.logger.propagate
        original_root_handlers = list(logging.getLogger().handlers)
        stream = io.StringIO()
        uvicorn_handler = logging.StreamHandler(stream)
        uvicorn_handler.setFormatter(logging.Formatter("%(levelname)s:%(name)s:%(message)s"))

        try:
            uvicorn_logger.handlers = [uvicorn_handler]
            main.logger.handlers = []
            main.logger.propagate = True

            configured = main._configure_worker_logger()
            main._configure_worker_logger()

            self.assertIs(configured, main.logger)
            self.assertEqual(main.logger.handlers, [uvicorn_handler])
            self.assertFalse(main.logger.propagate)
            self.assertEqual(logging.getLogger().handlers, original_root_handlers)

            main.logger.info("Worker visibility check")
            self.assertEqual(
                stream.getvalue().strip(),
                "INFO:app.main:Worker visibility check",
            )
        finally:
            uvicorn_logger.handlers = original_uvicorn_handlers
            main.logger.handlers = original_main_handlers
            main.logger.propagate = original_main_propagate

    async def test_lifespan_cancels_and_awaits_workers_gracefully_on_shutdown(self):
        created_tasks = []
        original_create_task = main.asyncio.create_task

        def capture_create_task(coro):
            task = original_create_task(coro)
            created_tasks.append(task)
            return task

        with (
            patch.object(main.firestore, "client", return_value=object()),
            patch.object(main, "run_expiry_sweep", return_value=0),
            patch.object(main, "run_realtime_expiry_sweep", return_value=0),
            patch.object(main.asyncio, "create_task", side_effect=capture_create_task),
            self.assertLogs(main.logger, level="INFO"),
        ):
            async with main.lifespan(main.app):
                await asyncio.sleep(0)
                self.assertEqual(len(created_tasks), 2)
                self.assertTrue(all(not task.done() for task in created_tasks))

        self.assertTrue(all(task.done() for task in created_tasks))
        self.assertTrue(all(task.cancelled() for task in created_tasks))


if __name__ == "__main__":
    unittest.main()
