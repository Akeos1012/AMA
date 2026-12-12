import React, { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { authenticatedFetch } from "../../../services/api.js";
import { createRealtimeWebSocketConnection } from "../../../services/realtimeWebSocket.js";
import "./TeacherRealtimeHost.css";

async function readResponse(response) {
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an unexpected response.");
  }
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : `Request failed (${response.status}).`);
  }
  return data;
}

export default function TeacherRealtimeHost({ user, initialSession, onClose }) {
  const [session, setSession] = useState(initialSession);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState("Connecting");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [results, setResults] = useState(null);
  const [now, setNow] = useState(Date.now());
  const connectionRef = useRef(null);

  const roomUrl = useMemo(
    () => `${window.location.origin}/student/quizzes?room=${encodeURIComponent(session.room_code)}`,
    [session.room_code],
  );
  const remainingSeconds = session.question_deadline
    ? Math.max(0, Math.ceil((new Date(session.question_deadline).getTime() - now) / 1000))
    : null;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(roomUrl, { width: 180, margin: 1 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch((qrError) => {
        console.error("Could not generate realtime quiz QR code:", qrError);
        if (active) setError("The QR code could not be generated. Students can still join with the room code.");
      });
    return () => {
      active = false;
    };
  }, [roomUrl]);

  useEffect(() => {
    const connection = createRealtimeWebSocketConnection({
      user,
      sessionId: session.session_id,
      onStatus: (status) => {
        const labels = {
          connecting: "Connecting",
          connected: "Connected",
          reconnecting: "Reconnecting",
          failed: "Connection failed",
        };
        setConnection(labels[status] || status);
      },
      onMessage: (message) => {
        if (message.type === "state") setSession(message.data);
      },
      onError: (connectionError) => {
        if (connectionError.connectionType === "auth") {
          setError("Authentication or live quiz access was denied. Please reopen the session.");
        } else if (connectionError.connectionType === "token") {
          setError("Unable to refresh Firebase authentication for the live quiz.");
        } else if (connectionError.connectionType === "retry-limit") {
          setError("The live session connection could not be restored.");
        } else if (connectionError.connectionType === "protocol") {
          setError("A live session update could not be read.");
        }
      },
    });
    connectionRef.current = connection;
    return () => {
      connection.stop();
      if (connectionRef.current === connection) connectionRef.current = null;
    };
  }, [session.session_id, user]);

  useEffect(() => {
    if (["completed", "closed"].includes(session.status)) {
      connectionRef.current?.stop();
    }
  }, [session.status]);

  useEffect(() => {
    const timerId = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timerId);
  }, []);

  useEffect(() => {
    if (!["completed", "closed"].includes(session.status) || results) return;
    let active = true;
    authenticatedFetch(
      user,
      `/api/realtime/sessions/${encodeURIComponent(session.session_id)}/results`,
    )
      .then(readResponse)
      .then((data) => {
        if (active) setResults(data);
      })
      .catch((resultError) => {
        console.error("Could not load realtime results:", resultError);
        if (active) setError(resultError.message || "Unable to load final results.");
      });
    return () => {
      active = false;
    };
  }, [results, session.session_id, session.status, user]);

  const sendAction = async (action, options = {}) => {
    setError("");
    try {
      const response = await authenticatedFetch(
        user,
        `/api/realtime/sessions/${encodeURIComponent(session.session_id)}${action}`,
        options,
      );
      setSession(await readResponse(response));
    } catch (actionError) {
      console.error(`Realtime host action failed (${action}):`, actionError);
      setError(actionError.message || "Unable to update the live quiz.");
    }
  };

  const closeSession = () => {
    if (!window.confirm("End this realtime quiz for everyone? Students will no longer be able to join or answer.")) {
      return;
    }
    connectionRef.current?.stop();
    sendAction("/close", { method: "POST" });
  };

  return (
    <section className="realtime-host" aria-labelledby="realtime-host-title">
      <header className="realtime-host-header">
        <div>
          <p className="realtime-host-eyebrow">Teacher host</p>
          <h2 id="realtime-host-title">{session.title}</h2>
          <p>{session.participant_count} connected · {session.status} · {connection}</p>
        </div>
        <button type="button" className="secondary-button" onClick={onClose}>
          Back to records
        </button>
      </header>

      {error && <p className="realtime-host-error" role="alert">{error}</p>}

      <div className="realtime-host-grid">
        {session.room_code && <aside className="realtime-host-room">
          <p>Room code</p>
          <strong aria-label="Room code">{session.room_code}</strong>
          <p className="realtime-host-url">{roomUrl}</p>
          {qrDataUrl && <img src={qrDataUrl} alt="QR code for students to join this live quiz" />}
          <p>Students scan the code or enter it in Student Panel → Join Realtime Quiz.</p>
        </aside>}

        <section className="realtime-host-content">
          {session.status === "waiting" && (
            <div className="realtime-host-lobby">
              <h3>Waiting lobby</h3>
              <p>Start when your students are ready. The room code stays active until the session ends.</p>
              <button
                type="button"
                className="primary-button"
                onClick={() => sendAction("/start", { method: "POST" })}
              >
                Start Quiz
              </button>
            </div>
          )}

          {session.current_question && session.status === "active" && (
            <div className="realtime-host-question">
              <div className="realtime-host-question-meta">
                <span>Question {session.current_question_index + 1} of {session.question_count}</span>
                {remainingSeconds !== null && <strong>{remainingSeconds}s</strong>}
              </div>
              <h3>{session.current_question.prompt}</h3>
              {session.current_question.options && (
                <ol>
                  {session.current_question.options.map((option) => <li key={option}>{option}</li>)}
                </ol>
              )}
              <div className="realtime-host-counters">
                <span>{session.submissions_received} / {session.participant_count} answers</span>
                {session.answer_revealed && (
                  <>
                    <span>{session.correct_responses} correct</span>
                    <span>{session.incorrect_responses} incorrect</span>
                  </>
                )}
              </div>
              {session.answer_revealed && (
                <p className="realtime-host-correct-answer">
                  Correct answer: {String(session.correct_answer)}
                </p>
              )}
              <div className="realtime-host-actions">
                <button type="button" className="secondary-button" onClick={() => sendAction("/pause", { method: "POST" })}>
                  Pause
                </button>
                <button type="button" className="primary-button" onClick={() => sendAction("/advance", { method: "POST" })}>
                  {session.current_question_index + 1 >= session.question_count ? "Finish Quiz" : "Next Question"}
                </button>
              </div>
            </div>
          )}

          {session.status === "paused" && (
            <div className="realtime-host-lobby">
              <h3>Quiz paused</h3>
              <button type="button" className="primary-button" onClick={() => sendAction("/resume", { method: "POST" })}>
                Resume Quiz
              </button>
            </div>
          )}

          {["completed", "closed"].includes(session.status) && (
            <div className="realtime-host-lobby">
              <h3>Session {session.status}</h3>
              <p>Final participant scores are saved for review.</p>
            </div>
          )}

          <section className="realtime-host-participants">
            <h3>Participants ({session.participants?.length || 0})</h3>
            {session.participants?.length ? (
              <ul>
                {session.participants.map((participant) => (
                  <li key={participant.student_uid}>
                    <span>{participant.name}</span>
                    <span>{participant.score} pts · {participant.correct_count} correct</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Students who join will appear here.</p>
            )}
          </section>

          {session.display_leaderboard && session.leaderboard?.length > 0 && (
            <section className="realtime-host-leaderboard">
              <h3>Leaderboard</h3>
              <ol>
                {session.leaderboard.map((participant) => (
                  <li key={participant.student_uid}>
                    <span>{participant.name}</span><strong>{participant.score} pts</strong>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {results && (
            <section className="realtime-host-results">
              <h3>Final results</h3>
              <p>Class average: {results.class_average_score} points · Accuracy: {results.class_accuracy}% · Average response time: {(results.average_response_time_ms / 1000).toFixed(1)}s</p>
              <h4>Question performance</h4>
              <ul>{results.question_summaries?.map((question) => <li key={question.question_number}>Q{question.question_number}: {question.correct_count} correct · {question.incorrect_count} incorrect · {question.unanswered_count} unanswered · {question.accuracy}% accuracy</li>)}</ul>
              <ol>
                {results.participants.map((participant) => (
                  <li key={participant.student_uid}>
                    <span>{participant.name}</span>
                    <strong>#{participant.rank} · {participant.score} points · {participant.correct_count} correct · {participant.incorrect_count} incorrect · {participant.unanswered_count} unanswered · {(participant.response_time_ms / 1000).toFixed(1)}s total / {(participant.average_response_time_ms / 1000).toFixed(1)}s avg</strong>
                    <ol>{participant.question_results.map((question) => <li key={question.question_number}>Q{question.question_number}: {question.is_correct ? "Correct" : question.unanswered ? "Unanswered" : "Incorrect"} · answer: {question.submitted_answer == null ? "—" : String(question.submitted_answer)} · {question.points_awarded} pts · {(question.response_time_ms / 1000).toFixed(1)}s</li>)}</ol>
                  </li>
                ))}
              </ol>
              {results.leaderboard_visible && <><h4>Final leaderboard</h4><ol>{results.leaderboard.map((participant) => <li key={participant.student_uid}><span>#{participant.rank} {participant.name}</span><strong>{participant.score} points</strong></li>)}</ol></>}
            </section>
          )}
        </section>
      </div>

      {!["completed", "closed"].includes(session.status) && (
        <footer className="realtime-host-footer">
          <button type="button" className="secondary-button" onClick={closeSession}>
            Close session
          </button>
        </footer>
      )}
    </section>
  );
}
