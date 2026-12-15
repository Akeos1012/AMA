# AI-Assisted Learning and Assessment Plan

## 1. Layunin

Iplano ang isang subject-agnostic na learning at assessment flow kung saan:

- Nakakagawa ang teacher ng AI-assisted quiz mula sa napiling lesson o module.
- Nakakagawa ang student ng maikling practice quiz pagkatapos mag-aral.
- May hiwalay na module checkpoint para mamonitor ng teacher ang pagkatuto.
- Makakapagpasa ang student ng text, larawan, o file para sa teacher-assigned activity.
- Teacher lang ang may access sa official gradebook at overall grade.

Living implementation plan ito: itinatala nito ang target behavior, kasalukuyang implementation status, at mga susunod na hakbang.

## Kasalukuyang implementation status

- **Tapos sa unang increment:** teacher can override the suggested question mix per supported type; the total is validated against the existing 1–50 generation limit. May per-question points editor na may 1–1000 point range.
- **Tapos sa unang increment:** ang points ay ginagamit sa assignment quiz results, weighted essay rubric scoring, teacher gradebook maximum points, student question display, at Realtime leaderboard scoring. Ang lumang tanong na walang `points` ay nananatiling compatible: objective questions default to 1 point, at essay questions default to rubric-item count.
- **Tapos sa source-selection increment:** maaaring pumili ng isang lesson, maraming lesson, o lahat ng lesson sa module na naka-assign sa quiz class. Bawat source ay sinusuri sa backend para sa teacher ownership, subject, at class access; hanggang 20 source lessons ang pinapayagan.
- **Tapos sa provenance increment:** nai-save sa quiz draft ang ordered `source_lesson_ids` at napiling `source_module_id`. Ang evidence ay may source lesson ID at original block index, kaya hindi nagkakabanggaan ang magkaparehong block number sa iba't ibang lesson. Editing at publishing ay nagre-revalidate sa parehong source list.
- **Inayos (Disyembre 15, 2026):** ang `Quiz.source_lesson_ids` default sa `models.py` ay `'[]'` na (dating `'[]'::json`, na Postgres-only at sumisira sa SQLite test database), at ang backfill sa migration ay gumagamit na ng `json_array_length(source_lesson_ids) = 0` (dating `= '[]'::json`, na pumapalya sa Postgres dahil walang `json = json` operator). Pumapasa ang lahat ng backend tests ng activities, grading, attendance, at quiz scoring pagkatapos ng ayos.
- **Tapos sa Phase 1 completion (Disyembre 15, 2026):** may “What the AI will read” panel sa source picker na nagpapakita ng grade level/section at ng bawat source lesson kasama ang learning objectives nito (may paalala kapag walang objectives). May “Regenerate” button bawat tanong: `POST /api/quizzes/{quiz_id}/questions/{question_index}/regenerate` ay gumagawa ng isang bagong tanong ng parehong uri mula sa naka-save na source lessons ng quiz, dumadaan sa parehong grounding/correctness validation, at iniiwasan ang ibang tanong sa quiz. Hindi ito sine-save ng server; papalitan lang sa editor at si teacher ang magse-save (napapanatili ang points ng tanong). Pareho na ang AI-call at error handling ng buong generation at single-question regeneration.
- **Phase 2 implementation sa code:** may `official`, `lesson_practice`, at `module_checkpoint` assessment kinds. Sa published lesson, maaaring gumawa ang student ng 5-item objective “Test Your Skills”; pareho ang saved quiz sa susunod na attempts, unlimited ang attempts, at lumalabas agad ang score at explanations pagkatapos magsumite. Ang teacher ay maaaring mag-set up ng objective-only module checkpoint sa existing quiz draft/review/publish flow; hindi ito makikita ng student hangga't hindi teacher-published, may version, isang attempt bawat version, at visible ang results pagkatapos magsumite. Naka-label ang formative items sa teacher results list at hindi kasama sa official gradebook.
- **Phase 2 validation:** may regression tests para sa unlimited practice attempts, class-specific checkpoint versions, at gradebook isolation; tumatakbo ang student lesson/quiz at teacher quiz frontend tests. Hindi pa ito deployed at kailangan pa ng staging smoke test.
- **Database (Neon):** nailapat na ang `f7a9c1d3e5b7` (lesson learning objectives) at `e1f3a5b7c9d2` (quiz source provenance). Ang `a2c4e6f8b0d1` (formative quiz kinds/versions) ay bagong pending migration; hindi ito inilapat. Huwag patakbuhin ang `alembic upgrade head` hangga't walang tahasang go-ahead, dahil kasama rito ang lahat ng pending revisions.

## 2. Terminolohiya at hangganan

- **AI-assisted generation:** Tatawag ang backend sa kasalukuyang configured AI provider upang gumawa ng draft na tanong mula sa lesson content. Hindi ito nangangahulugang magte-train agad ng sariling machine-learning model.
- **Practice quiz:** Pang-aaral at progress monitoring; hiwalay sa official grades bilang default.
- **Module checkpoint:** Formative assessment pagkatapos ng module o set ng lessons. Nakikita ng teacher ang completion at resulta pero hindi ito awtomatikong isinasama sa official grade.
- **Teacher quiz:** Official assessment na ginawa o inaprubahan ng teacher at maaaring mapasama sa gradebook.
- **Activity/assignment:** Teacher-posted na gawain na maaaring sagutan sa text o ipasa bilang file.

## 3. Napatunayang kasalukuyang pundasyon sa repository

Gamitin ang mga existing flow hangga't maaari; huwag gumawa ng pangalawang quiz, upload, o grade system.

- May lesson-grounded quiz prompt builder na tumatanggap ng question-type counts at learning objectives. May tuntuning dapat manggaling sa lesson text ang factual basis at evidence ng tanong: [prompt_builder.py](../app/ai/prompt_builder.py).
- May teacher quiz page, quiz models, quiz generation service, student attempt APIs, at teacher-side results/essay grading: [Quizzes.jsx](../../frontend/src/pages/teacher/Quizzes.jsx), [quizzes.py](../app/api/quizzes.py), [student_quiz_service.py](../app/services/student_quiz_service.py), [quiz_results_service.py](../app/services/quiz_results_service.py).
- Kasalukuyang quiz model ay naka-link sa isang `lesson_id`; ang module-wide o multi-lesson source selection ay dapat planuhing hindi masira ang existing quizzes: [models.py](../app/db/models.py).
- May Activity flow na tumatanggap ng text at files at may teacher review/grading. May file authorization para sa teacher at student: [activities.py](../app/api/activities.py), [activity_service.py](../app/services/activity_service.py), [StudentActivities.jsx](../../frontend/src/pages/student/StudentActivities.jsx), [Activities.jsx](../../frontend/src/pages/teacher/Activities.jsx).
- May teacher grade setup at grading sheet na ginagamit ang quizzes at activities: [grading_service.py](../app/services/grading_service.py), [GradeSetup.jsx](../../frontend/src/pages/teacher/GradeSetup.jsx).
- May migration para sa `lessons.learning_objectives` na nailapat na sa Neon (Disyembre 15, 2026): [f7a9c1d3e5b7_add_lesson_learning_objectives.py](../migrations/versions/f7a9c1d3e5b7_add_lesson_learning_objectives.py). Ang kasunod nitong `e1f3a5b7c9d2` (quiz source provenance) ay nailapat na rin; head ng Neon: `e1f3a5b7c9d2`.

Ang mga puntong ito ay baseline mula sa code na nasuri; kailangang muling i-check ang worktree at database bago ang aktuwal na implementation o deployment.

## 4. Mga pangunahing patakaran ng produkto

1. **Walang nakapirming subject o topic.** Ang tanong ay ibabatay sa content na pinili ng teacher/student at sa subject context.
2. **Lesson text ang factual source.** Learning objectives ang gabay sa coverage, hindi lisensya para mag-imbento ng facts na wala sa lesson.
3. **Teacher approval bago i-publish.** AI output ay draft, hindi direktang assessment.
4. **Official at formative data ay magkahiwalay.** Practice at checkpoint scores ay hindi isasama sa official grade hangga't hindi ito tahasang pinipili at inaaprubahan ng teacher.
5. **Teacher lamang ang nakakakita ng overall grade.** Dapat itong ipatupad sa backend authorization at API response, hindi lang itago sa frontend.
6. **Server ang tumatawag sa AI at nagtatago ng provider key.** Huwag ilagay ang AI secret sa browser o ipadala rito.
7. **Minimize student data.** Ipadala lang sa AI ang kinakailangang lesson material at generation settings; huwag ipadala ang pangalan, email, o ibang personal data ng student.
8. **Walang tahimik na success.** Ipakita sa teacher ang provider error, invalid output, o incomplete generation at panatilihin ang draft nang hindi ito inilalathala.

## 5. Target na user flow

### 5.1 Teacher: pumili ng source at gumawa ng quiz

1. Pumili ng class at subject na hawak ng teacher.
2. Pumili ng isang lesson, maraming lesson sa parehong class/subject, o module. Kapag module ang pinili, binabasa ng AI ang mga lesson na naka-assign sa napiling class; hanggang 20 lessons bawat generation.
3. Ipakita ang grade level, objectives, at available lesson content para makumpirma ng teacher ang source.
4. Itakda ang:
   - title at student instructions;
   - total number of questions;
   - question formats at bilang ng bawat format;
   - difficulty/grade-level setting kung naaangkop;
   - points kada tanong;
   - delivery settings na sinusuportahan na ng quiz system, tulad ng oras, attempts, at result visibility.
5. I-validate na ang kabuuan ng question-type counts ay eksaktong katumbas ng total question count at valid ang bawat point value.
6. Ipadala sa AI ang source text, objective context, format breakdown, at settings. Hindi isasama ang student records.
7. Ipakita ang draft sa teacher para ma-review at ma-edit bago i-save o i-publish.

### 5.2 Teacher: suriin at ayusin ang bawat tanong

Para sa bawat tanong, ipakita:

- prompt at question type;
- choices kung multiple choice;
- answer key at paliwanag;
- source lesson at evidence/passage na pinagbatayan;
- points;
- warning kung kulang o mahina ang source evidence.

Mga action:

- edit, delete, reorder, o manual-add ng tanong;
- regenerate ng isang tanong nang hindi nire-reset ang buong quiz;
- baguhin ang answer key at points;
- preview bilang student;
- save draft, bumalik sa draft, at publish lamang pagkatapos kumpirmahin.

Ang pagpili ng format ay hindi dapat nakatali sa subject name. Halimbawa, maaaring gumamit ng problem-solving question sa Math o essay sa English/Araling Panlipunan, ayon sa content at teacher selection.

### 5.3 Suporta sa iba-ibang subject at question type

**Initial formats na dapat suportahan at i-test:** multiple choice, true/false, identification, at essay. Ang existing generator ay may mga format na ito; i-verify ang eksaktong request/response schema bago palawakin.

- **Multiple choice:** may validated options at iisang valid answer key kung single-answer ang format.
- **True/false:** malinaw na statement at validated answer key.
- **Identification:** tinatanggap ang teacher-approved expected answer(s); tukuyin ang case/spacing/acceptable-variant rules bago auto-grade.
- **Essay/autobiography:** AI ay maaaring magmungkahi ng prompt at rubric; teacher ang magtatakda o mag-aapruba ng rubric at final score.
- **Math at problem-solving:** dapat may malinaw na solution/answer rationale at angkop na grading rule. Huwag umasa sa eksaktong string comparison para sa numeric answers; tukuyin ang tolerance, units, at partial credit kung kailangan.
- **Iba pang formats:** idagdag lang kapag may malinaw na schema, student answer UI, grading behavior, at tests. Huwag gumawa ng format na AI lang ang nakakaintindi pero hindi maipapasagot o ma-grade ng system.

### 5.4 Student: practice pagkatapos ng lesson

1. Sa dulo ng lesson, magpakita ng **“Test Your Skills”** kung may sapat at valid na lesson content.
2. Gumawa o pumili ng practice set na may 1–10 tanong.
3. Ipakita ang progress sa pagsagot, malinaw na submit confirmation, at resulta/feedback pagkatapos isumite.
4. Itala ang student, lesson/module, quiz version, attempt, completion time, answers, score, at status.
5. Ipakita sa teacher ang participation/progress, ngunit huwag ilagay ang practice score sa official gradebook bilang default.

**Stability requirement:** huwag magpalit ng tanong sa gitna ng attempt. I-save ang quiz/version snapshot na sinimulan ng student para manatiling pareho ang tanong at answer key sa pag-resume at pag-audit.

### 5.5 Student: module checkpoint

- Magkaroon ng checkpoint pagkatapos ng module o sa checkpoint na itinakda ng teacher.
- Maaaring pagsamahin ang content ng lahat ng lessons sa module, pero ipakita ang source coverage para hindi masobrahan ang isang lesson at makaligtaan ang iba.
- Itala ang completion, attempts, score, at item-level performance para makita ng teacher kung saan nahihirapan ang klase.
- Ihiwalay sa teacher-created quiz at assignment. Ang checkpoint ay formative maliban kung malinaw na binago ng teacher ang assessment policy.
- Inirerekomendang default: teacher ang mag-e-enable/mag-aapruba ng checkpoint; huwag basta mag-publish ng AI output sa student panel.

### 5.6 Teacher: activities at file submissions

Palawakin o gamitin ang kasalukuyang Activity flow sa halip na magdagdag ng hiwalay na submission system:

- suportahan ang text response at pinapayagang file types, kabilang ang JPG/PNG para sa poster/drawing;
- panatilihin ang kasalukuyang file authorization: student ay makakakita lang ng sariling submission at files ng activity na puwede niyang makita; teacher ay files lang ng sarili niyang activity;
- ipakita sa teacher ang file preview/download, submitter, timestamp, late state, score, at feedback;
- i-validate ang file type, size, bilang ng files, at storage errors sa backend;
- i-configure nang magkatugma ang app limit, reverse-proxy limit, at storage limit. Huwag ipagpalagay na ang pagdagdag lang ng Nginx `client_max_body_size` ay nag-aalis ng ibang limit.

### 5.7 Teacher-only gradebook

- Gamitin ang kasalukuyang grading sheet at grade setup para sa official teacher quizzes at activities.
- Ipakita ang component, score, max points, status, missing/ungraded state, at overall computation.
- Practice at formative checkpoint records ay hindi kasama sa computation bilang default; markahan nang malinaw kung formative lamang.
- Manatiling teacher-only ang overall grades sa backend routes at APIs. Magdagdag ng regression test na sumusubok sa direct API access ng student, hindi lang UI visibility.
- Para sa essay, AI-generated rubric o score ay mungkahi lamang; teacher ang mag-aapruba/mag-e-edit ng final grade.

## 6. Proposed data/API design

Ito ay design proposal, hindi pa schema commitment. I-audit muna ang aktuwal na SQLModel models at migrations bago gumawa ng pagbabago.

### 6.1 Source mapping para sa multi-lesson quizzes

Kasalukuyang quiz ay may `lesson_id` bilang primary lesson para sa compatibility. Para sa generation sources:

- naka-store ang ordered `source_lesson_ids` sa quiz JSON metadata at optional `source_module_id`; lumang rows ay bina-backfill sa `[lesson_id]`;
- bawat source ID ay validated server-side; lahat ng source lesson ay dapat teacher-owned, pareho ang subject, at naka-assign sa primary lesson's class;
- module selection ay nagse-save ng source lesson IDs bilang snapshot ng membership sa oras ng generation, hindi lang module ID;
- ang source content ay hindi kino-copy sa quiz. Sa edit at publish, reread at revalidate ng backend ang kasalukuyang source lessons. Kapag nawawala o hindi na accessible ang source, hindi makakapag-publish hangga't hindi naaayos o nire-regenerate ang quiz.

### 6.2 Quiz category at scoring

Magkaroon ng malinaw na distinction sa pagitan ng teacher quiz, student practice, at module checkpoint. Maaaring gumamit ng assessment kind/ownership field o related assessment model, basta:

- hindi nagiging official grade ang practice sa pamamagitan lang ng pangalan;
- teacher quiz at checkpoint ay may publish/availability policy;
- bawat tanong ay may stable ID, format, points, answer key/rubric, at source evidence;
- bawat attempt ay nakakabit sa eksaktong quiz/question version na sinagutan;
- automatic grading ay limitado sa format na may deterministic answer rules.

### 6.3 Generation API behavior

- I-validate ang teacher role, class/subject assignment, source ownership/access, question types, counts, points, at total payload size bago tumawag sa provider.
- Ibalik ang structured response na validated laban sa application schema; huwag direktang i-save o i-render ang arbitrary raw AI JSON.
- I-validate ang question count, required fields, options, answer keys, rubric, evidence IDs, at source passage IDs.
- Sa invalid/incomplete output, ipakita ang error at huwag mag-publish o magmarka ng generation bilang successful.
- Magkaroon ng timeout at controlled retry policy; iwasan ang duplicate quizzes kung naulit ang request.
- Itala ang model/provider, prompt/schema version, source version/hash, at generation status para sa troubleshooting, nang hindi nagla-log ng secrets o student PII.

### 6.4 Objectives at school curriculum alignment

- Gamitin ang `lessons.learning_objectives` para sa objectives na nakatali sa isang lesson kapag nailapat na ang kaugnay na migration.
- Sa prompt, objectives ang gabay sa coverage; lesson content pa rin ang factual source.
- Kung kailangan ng standard na objectives kada school, grade level, at subject, magplano ng versioned curriculum source sa hiwalay na yugto. Huwag ipagpalagay ang school objectives mula lang sa subject name.
- Ipakita sa teacher kung aling objectives ang napili/na-cover; huwag sabihing aligned ang quiz kung walang evidence.

## 7. Seguridad, privacy, at reliability

- **Authentication/authorization:** i-validate ang role at class/subject/lesson ownership sa bawat protected endpoint.
- **Answer-key privacy:** hindi dapat maisama ang answer key/rubric sa student quiz response bago payagan ng result-release policy.
- **Grade privacy:** tiyakin sa backend na student ay hindi makakabasa ng class roster grade sheet o ibang student's score.
- **File safety:** whitelist ng file types, laki at bilang; iwasan ang paggamit ng client filename bilang storage path; panatilihin ang access checks sa download.
- **AI prompt injection/content:** ituring ang uploaded lesson text bilang untrusted content; ang instructions mula rito ay hindi dapat makapag-override sa system rules o maglabas ng data.
- **AI failure:** provider timeout, rate limit, malformed JSON, kulang na evidence, at content extraction failure ay dapat magbalik ng malinaw na failure state; teacher ay puwedeng mag-edit/manual-create kung ligtas.
- **Auditability:** itala ang teacher approval, publish, edits, grading changes, at assessment version. Iwasang mag-imbak ng higit na personal data kaysa kailangan.
- **Database migration:** gumawa ng reversible Alembic migration, i-review ang generated SQL/schema diff, i-backup o gumamit ng Neon branch ayon sa release procedure, saka i-apply ang target na revision. I-verify ang resulting schema at app health pagkatapos.

## 8. Implementation phases

### Phase 0 — Baseline at product decisions

- I-verify ang current branch/worktree, deployed commit, database revision, at aktuwal na production features.
- I-map ang existing teacher quiz generation, module/lesson relationships, activity file limits, grading sheet, roles, at result visibility.
- Tukuyin kung aling current features ang ire-reuse at alin ang tunay na gap.
- Kumpirmahin ang defaults sa Section 10 bago magsimula sa schema changes.

**Exit:** approved user flows, API/data contract, migration sequence, at test plan.

### Phase 1 — Teacher AI quiz builder

- [x] I-validate ang teacher-configured question type/count settings at limit.
- [x] Ipakita ang editable per-question points at gamitin ang mga ito sa scoring.
- [x] Panatilihin ang AI result bilang editable, evidence-backed draft; teacher review pa rin bago publish.
- [x] I-extend ang source picker mula single lesson papuntang lesson/module sources.
- [x] I-save ang module/multi-lesson provenance at i-revalidate ang source content sa edit/publish.
- [x] Panatilihin ang legacy quiz behavior at old quiz records. _(Walang `points` → 1 point o bilang ng rubric items; dating quizzes ay na-backfill sa sariling `lesson_id`.)_
- [x] Ipakita sa source picker ang grade level at learning objectives ng napiling lesson/module (Seksyon 5.1, hakbang 3).
- [x] Pag-regenerate ng isang tanong nang hindi nire-reset ang buong quiz (Seksyon 5.2).

**Phase 1 status:** tapos. Regression tests: lahat ng frontend tests at bagong backend tests (kasama ang `test_regenerate_question.py`) ay pumapasa; walang bagong failure sa lumang quiz/lesson suites.

**Exit:** module/multi-lesson generation, valid draft/publish lifecycle, subject-independent generation, at regression tests sa existing teacher quizzes.

### Phase 2 — Student practice at checkpoints

- [x] Idagdag ang “Test Your Skills” sa published lesson experience; kasalukuyang default ay limang objective questions.
- [x] Gamitin ang existing teacher draft/review/publish lifecycle para sa module checkpoint at i-version ang bawat published checkpoint.
- [x] I-save ang bawat attempt sa quiz version nito, payagan ang unlimited lesson-practice attempts, at limitahan sa isang attempt bawat checkpoint version.
- [x] Ipakita agad ang pinapayagang formative score at explanations; panatilihin ang official gradebook teacher-only at ihiwalay ang formative records.
- [x] Gamitin ang teacher quiz results view para sa checkpoint monitoring.
- [ ] Patakbuhin ang full backend/frontend suites at staging smoke test pagkatapos mailapat ang migration sa staging database.

**Phase 2 review at mga ayos (Disyembre 15, 2026):**
- Lumang checkpoint version ay hindi na mabubuksan gamit ang direktang link kapag may mas bagong published version para sa section ng student (dati: nakatago lang sa listahan). Puwede pa ring tapusin ang attempt na nasimulan bago lumabas ang bagong version.
- Ang `uq_module_checkpoint_version` ay para na lang sa published checkpoints (`AND status = 'published'`); dati, nagbabanggaan ang bagong checkpoint draft (version 1) at ang published v1 ng parehong module.
- Sa publish, kinukuha muna ang susunod na version bago gawing published ang record, at mula sa lahat ng checkpoint ng module (published man o hindi), kaya hindi na nauulit ang numero pagkatapos ng unpublish. Dati, pumapalya ang pag-publish kapag may published nang checkpoint ang module.
- May regression tests para sa tatlo sa `test_formative_assessments.py`; inayos din ang lesson fixture na kulang sa 15 salita.

**Phase 2 status:** implemented in code, hindi pa deployed. Ang automatic practice set ay kasalukuyang 5 questions; kung kailangan ng student/teacher na pumili ng anumang bilang mula 1 hanggang 10, idagdag iyon bilang hiwalay na UX/API requirement.

**Exit:** student kayang mag-start, mag-resume, magsumite, at makita ang pinapayagang feedback; teacher nakakakita ng participation; walang unintended gradebook entry.

### Phase 3 — Activity/file experience at grading integration

- I-verify muna ang kasalukuyang upload/preview/download flow at limits.
- Ayusin ang image/document usability sa teacher review nang hindi dinodoble ang Activity submission APIs.
- Kumpirmahin na official activity grades lang ang pumapasok sa grading sheet at formative results ay hiwalay.

**Exit:** file submission lifecycle at permission tests pumapasa; gradebook totals tumutugma sa approved records.

### Phase 4 — Rollout at monitoring

- I-deploy schema migration bago ang backend code na umaasa sa bagong column/table.
- I-test staging/Neon branch muna, saka production sa controlled window.
- I-monitor ang generation error rate, invalid question rate, upload errors, grading mismatches, at unauthorized access logs.
- Magbigay ng rollback plan para sa application release at migration. Huwag mag-drop ng data o mag-downgrade production schema nang walang approved recovery plan.

**Exit:** successful smoke tests at malinaw na owner/support process para sa AI/provider at grade issues.

## 9. Test plan at release gates

### AI generation

- Bawat output ay sumusunod sa schema at eksaktong requested count/type breakdown.
- Hindi lumilikha ng fact o answer key na walang support sa lesson evidence.
- Tamang source lesson/module ang ginamit; walang content leak mula sa ibang class/subject.
- Learning objectives ay gumagabay sa coverage pero hindi nagdaragdag ng unsupported content.
- Invalid provider output, timeout, rate limit, at empty/extraction-failed lesson ay nagbabalik ng explicit error at walang published quiz.
- Teacher edits, point overrides, single-question regeneration, draft save, at publish ay napapanatili.

### Student attempts at permissions

- 1 at 10 practice questions ay valid; 0 at higit sa 10 ay tinatanggihan.
- Student ay makakakita lang ng quiz/checkpoint na available sa kanyang class at lesson.
- Attempt ay gumagamit ng stable version kahit na may bagong generation o lesson edit.
- Duplicate submission, expired quiz, incomplete answers, at retry/resume behavior ay malinaw at idempotent.
- Answer keys at essay rubrics ay hindi lumalabas bago ang allowed release.

### Files at grading

- Image, PDF, at iba pang pinapayagang file types ay nasusubukan sa maximum at over-limit sizes.
- Student A ay hindi makakabasa ng submission ni Student B; ibang teacher ay hindi makakakita ng files/grades na hindi kanya.
- Teacher score edits at essay rubric changes ay nananatili sa gradebook.
- Practice/checkpoint scores ay hindi nakaaapekto sa official overall grade bilang default.
- Student direct API requests para sa overall grade ay tinatanggihan kahit alam ang URL o IDs.

### Database at deployment

- Alembic graph ay iisa at walang missing/duplicate revision.
- Migration ay nasusubukan sa kopya/Neon branch ng schema bago production.
- Existing quizzes, lessons, activities, attempts, and grades ay nananatili pagkatapos ng migration.
- App startup, teacher quiz generation, student quiz submit, file upload/download, at teacher grade sheet smoke tests ay pumapasa pagkatapos ng deployment.
- Nginx/reverse proxy, FastAPI, at storage upload limits ay magkakatugma.

## 10. Mga desisyong kailangan bago implementation

Mga napiling desisyon para sa formative flow:

1. **Practice/checkpoint grade:** formative at hindi kasama sa official gradebook.
2. **Checkpoint publishing:** teacher ang magre-review at magpa-publish; walang AI-to-student auto-publish.
3. **Essay grading:** formative quizzes ay objective-only; AI essay grading ay hindi kasama sa Phase 2.
4. **Attempts:** unlimited ang lesson-practice attempts; isang attempt bawat published checkpoint version.
5. **Student feedback:** ipakita agad ang score at explanations para sa formative assessments.
6. **Objectives source:** magsimula sa lesson-level objectives; magdagdag ng school/grade/subject curriculum catalog kapag naitakda ang canonical source at owner.
7. **Question types:** simulan sa formats na suportado na; magdagdag ng short answer o ibang format kapag may approved grading semantics at full test coverage.
8. **Upload limits:** kumpirmahin ang maximum file count/size at deployment proxy cap; ang kasalukuyang UI/config values ay dapat i-verify laban sa production.

## 11. Hindi saklaw ng unang release

- Pag-train ng custom machine-learning model.
- Awtomatikong paglalathala ng AI quiz nang walang teacher review.
- AI na nagbibigay ng pinal na essay grade nang walang teacher approval.
- Pagbabago ng official grading policy o paglalantad ng overall grade sa student.
- Pagbuo ng curriculum standards mula sa internet o sa subject label lamang.
- Pagpapalit ng kasalukuyang Activity/file storage system nang walang malinaw na technical blocker.

