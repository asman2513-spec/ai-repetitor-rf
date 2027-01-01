import { createHash, randomUUID } from "node:crypto";
import { AccountError, DAY } from "./accounts.mjs";
import { transaction } from "./database.mjs";

const MAX_HEARTBEAT_MS = 20_000;

const label = (value, length) => typeof value === "string" ? value.trim().slice(0, length) : "";
const dayOf = (time) => new Date(time).toISOString().slice(0, 10);

export function lessonPlace(input) {
  const moduleId = label(input?.moduleId, 120);
  const topicId = label(input?.topicId, 120);
  const level = label(input?.level, 20);
  if (!moduleId || !topicId || !["starter", "confident", "advanced"].includes(level)) return null;
  return { moduleId, topicId, level, step: Number.isSafeInteger(input.step) ? Math.max(0, Math.min(9999, input.step)) : 0 };
}

export function createStudy(db, now = Date.now) {
  const addDay = db.prepare(`INSERT INTO study_days VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(student_id, day) DO UPDATE SET active_ms = active_ms + excluded.active_ms,
      correct = correct + excluded.correct, incorrect = incorrect + excluded.incorrect,
      homework_correct = homework_correct + excluded.homework_correct,
      homework_incorrect = homework_incorrect + excluded.homework_incorrect,
      homework_checks = homework_checks + excluded.homework_checks`);
  const lastActivity = db.prepare("SELECT last_at, stopped FROM study_activity WHERE session_id = ? AND activity_id = ?");
  const storeActivity = db.prepare(`INSERT INTO study_activity VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(session_id, activity_id) DO UPDATE SET last_at = excluded.last_at, stopped = excluded.stopped`);
  const overlaps = "student_id = ? AND end_at >= ? AND start_at <= ?";
  const findIntervals = db.prepare(`SELECT start_at, end_at FROM study_intervals WHERE ${overlaps} ORDER BY start_at`);
  const deleteIntervals = db.prepare(`DELETE FROM study_intervals WHERE ${overlaps}`);
  const insertInterval = db.prepare("INSERT INTO study_intervals VALUES (?, ?, ?)");
  const nextTurn = db.prepare(`INSERT INTO study_lessons (session_id, lesson_key) VALUES (?, ?)
    ON CONFLICT(session_id, lesson_key) DO UPDATE SET latest_turn = latest_turn + 1 RETURNING id, latest_turn`);
  const advanceCursor = db.prepare(`INSERT INTO study_lesson_cursor VALUES (?, ?)
    ON CONFLICT(student_id) DO UPDATE SET lesson_id = MAX(lesson_id, excluded.lesson_id)`);
  const currentTurn = db.prepare(`SELECT 1 FROM study_lesson_cursor c JOIN study_lessons l ON l.id = c.lesson_id
    WHERE c.student_id = ? AND l.id = ? AND l.latest_turn = ?`);
  const progress = db.prepare("SELECT * FROM lesson_progress WHERE student_id=? AND module_id=? AND topic_id=? AND level=? AND revision=?");
  const keyOf = (student, input) => [student, input.moduleId, input.topicId, input.level, input.revision || "legacy"];
  const lookup = db.prepare("SELECT * FROM lesson_turns WHERE student_id=? AND turn_id=?");
  const stale = () => { throw new AccountError(409, "Урок изменился на другом устройстве. Откройте актуальное задание."); };
  const saveModule = db.prepare(`INSERT INTO study_modules VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(student_id, module_id) DO UPDATE SET title = excluded.title, topic_ids = excluded.topic_ids,
      topic_count = excluded.topic_count`);
  const saveTopic = db.prepare(`INSERT INTO study_topics VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(student_id, module_id, topic_id) DO UPDATE SET title = excluded.title, done = MAX(done, excluded.done)`);
  const savePlace = db.prepare(`INSERT INTO study_places VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(student_id) DO UPDATE SET module_id = excluded.module_id, topic_id = excluded.topic_id,
      title = excluded.title, level = excluded.level, step = excluded.step, phase = excluded.phase, note = excluded.note,
      updated_at = excluded.updated_at, revision=excluded.revision, verified=excluded.verified`);
  const findPlace = db.prepare(`SELECT module_id AS moduleId, topic_id AS topicId, title, level, step, phase, note,
    updated_at AS updatedAt, revision, verified FROM study_places WHERE student_id = ?`);
  const days = db.prepare(`SELECT day, active_ms AS activeMs, correct, incorrect, homework_correct AS homeworkCorrect,
    homework_incorrect AS homeworkIncorrect, homework_checks AS homeworkChecks
    FROM study_days WHERE student_id = ? ORDER BY day DESC LIMIT 90`);
  const totals = db.prepare(`SELECT COALESCE(SUM(active_ms), 0) AS activeMs,
    COALESCE(SUM(correct), 0) AS correct, COALESCE(SUM(incorrect), 0) AS incorrect,
    COALESCE(SUM(homework_correct), 0) AS homeworkCorrect, COALESCE(SUM(homework_incorrect), 0) AS homeworkIncorrect,
    COALESCE(SUM(homework_checks), 0) AS homeworkChecks FROM study_days WHERE student_id = ?`);
  // Historical done flags alone are not evidence of a server-graded exercise.
  const graded = `EXISTS (SELECT 1 FROM lesson_progress p WHERE p.student_id=t.student_id
    AND p.module_id=t.module_id AND p.topic_id=t.topic_id AND p.verified=1 AND p.completed=1)`;
  const doneTopics = db.prepare(`SELECT t.topic_id AS id, t.title, t.module_id AS moduleId
    FROM study_topics t WHERE t.student_id = ? AND t.done = 1 AND ${graded}
    ORDER BY t.title,t.topic_id,t.module_id LIMIT 101 OFFSET ?`);
  const modules = db.prepare(`SELECT m.module_id AS id, m.title,
    EXISTS (SELECT 1 FROM lesson_progress p WHERE p.student_id=m.student_id AND p.module_id=m.module_id AND p.verified=1) AS verified,
    MIN(m.topic_count, (SELECT COUNT(*) FROM study_topics t
      WHERE t.student_id = m.student_id AND t.module_id = m.module_id AND t.done = 1 AND ${graded}
        AND (m.topic_ids IS NULL OR t.topic_id IN (SELECT value FROM json_each(m.topic_ids))))) AS completed,
    m.topic_count AS total
    FROM study_modules m WHERE m.student_id = ? ORDER BY m.title,m.module_id LIMIT 101 OFFSET ?`);
  const homeworkAttempt = db.prepare("SELECT status, digest, started_at, result FROM homework_attempts WHERE student_id = ? AND attempt_id = ?");
  const claimHomework = db.prepare("INSERT INTO homework_attempts VALUES (?, ?, ?, ?, NULL, 'pending') ON CONFLICT DO NOTHING");
  const releaseHomework = db.prepare("DELETE FROM homework_attempts WHERE student_id = ? AND attempt_id = ? AND result IS NULL");
  const saveHomework = db.prepare("UPDATE homework_attempts SET result = ?, status=? WHERE student_id = ? AND attempt_id = ? AND result IS NULL AND status='pending' AND started_at=?");
  const storeCheck = db.prepare("INSERT INTO homework_checks (student_id, checked_at, task, verdict, done) VALUES (?, ?, ?, ?, ?)");
  const checks = db.prepare(`SELECT checked_at AS at, task, verdict, done FROM homework_checks
    WHERE student_id = ? ORDER BY id DESC LIMIT 30`);

  function credit(student, from, to) {
    if (from >= to) return;
    const midnight = Math.floor(to / DAY) * DAY;
    if (from < midnight) addDay.run(student, dayOf(from), midnight - from, 0, 0, 0, 0, 0);
    const elapsed = to - Math.max(from, midnight);
    if (elapsed > 0) addDay.run(student, dayOf(to), elapsed, 0, 0, 0, 0, 0);
  }

  function recordInterval(student, from, to) {
    if (from >= to) return;
    const covered = findIntervals.all(student, from, to);
    let cursor = from;
    for (const interval of covered) {
      credit(student, cursor, Math.min(to, interval.start_at));
      cursor = Math.max(cursor, interval.end_at);
    }
    credit(student, cursor, to);
    deleteIntervals.run(student, from, to);
    insertInterval.run(student, Math.min(from, covered[0]?.start_at ?? from), Math.max(to, cursor));
  }

  function activity(session, input) {
    const activityId = label(input?.activityId, 40);
    if (!/^[a-zA-Z0-9-]{16,40}$/.test(activityId)) return false;
    transaction(db, () => {
      const at = now();
      const previous = lastActivity.get(session.id, activityId);
      if (previous?.stopped || previous?.last_at > at) return;
      if (previous) recordInterval(session.student_id, Math.max(previous.last_at, at - MAX_HEARTBEAT_MS), at);
      storeActivity.run(session.student_id, session.id, activityId, at, Number(input.stop === true));
    });
    return true;
  }

  function beginLessonTurn(session, body) {
    const place = lessonPlace({ ...body.study, step: body.step, level: body.level });
    if (!place) return null;
    place.revision = body.study.revision || "legacy";
    const student = session.student_id;
    const turnId = body.turnId || randomUUID();
    const key = JSON.stringify([body.study.lessonId, ...keyOf(student, place)]);
    const digest = createHash("sha256").update(JSON.stringify([key, body.userText, body.exerciseId, body.plan, body.expectedVersion])).digest("hex");
    return transaction(db, () => {
      const previous = lookup.get(student, turnId);
      if (previous) {
        if (previous.digest !== digest) stale();
        if (previous.status === "succeeded") return { replay: JSON.parse(previous.response) };
        if (previous.status === "pending" && now() - previous.started < 120000)
          throw Object.assign(new AccountError(409, "Ход ещё выполняется. Повторите позже."), { turnPending: true });
      }
      const state = progress.get(...keyOf(student, place));
      const version = state?.version ?? 0;
      const exercise = state?.exercise && JSON.parse(state.exercise);
      if (body.expectedVersion != null && body.expectedVersion !== version) stale();
      if (body.exerciseId && body.exerciseId !== exercise?.id) stale();
      if (exercise && body.userText && body.exerciseId !== exercise.id) stale();
      if (body.verified && body.userText && !exercise) stale();
      place.step = state?.completed ? 0 : state?.step ?? 0;
      const turn = nextTurn.get(session.id, key);
      advanceCursor.run(student, turn.id);
      if (!currentTurn.get(student, turn.id, turn.latest_turn)) stale();
      const generation = (previous?.generation ?? 0) + 1;
      db.prepare("INSERT OR REPLACE INTO lesson_turns VALUES (?,?,?,?,?,'pending',NULL)")
        .run(student, turnId, digest, now(), generation);
      return { place, student, turnId, generation, id: turn.id, version: turn.latest_turn,
        expected: version, exercise, history: state ? JSON.parse(state.history) : [] };
    });
  }

  function failTurn(turn) {
    if (turn?.turnId) db.prepare("UPDATE lesson_turns SET status='failed' WHERE student_id=? AND turn_id=? AND generation=? AND status='pending'")
      .run(turn.student, turn.turnId, turn.generation);
  }

  function recordLesson(student, body, parsed, hasAnswer, turn, result = {}) {
    const place = turn?.place;
    if (!place || !parsed) return 0;
    const correct = Number(hasAnswer && parsed.verdict === "correct");
    const incorrect = Number(hasAnswer && parsed.verdict === "incorrect");
    const at = now();
    const step = Math.min(9999, place.step + correct);
    return transaction(db, () => {
      const key = keyOf(student, place);
      const pending = lookup.get(student, turn.turnId);
      if (turn.student !== student || !currentTurn.get(student, turn.id, turn.version) ||
          pending?.status !== "pending" || pending.generation !== turn.generation ||
          (progress.get(...key)?.version ?? 0) !== turn.expected) stale();
      const moduleTitle = label(body.study.moduleTitle, 160) || place.moduleId;
      const title = label(body.topic?.title, 160) || place.topicId;
      const ids = body.study.moduleTopicIds ?? [];
      const topicIds = [...new Set([...ids, place.topicId])];
      const count = Math.max(topicIds.length, Math.min(100000, body.study.moduleTopicCount || 0));
      if (correct || incorrect) addDay.run(student, dayOf(at), 0, correct, incorrect, 0, 0, 0);
      saveModule.run(student, place.moduleId, moduleTitle, count === topicIds.length ? JSON.stringify(topicIds) : null, count);
      saveTopic.run(student, place.moduleId, place.topicId, title, Number(!!parsed.done && !!body.verified));
      savePlace.run(student, place.moduleId, place.topicId, title, place.level, step, parsed.done ? "completed" : parsed.phase ?? "",
        label(parsed.say, 180), at, place.revision, Number(!!body.verified));
      const block = parsed.board?.find(b => ["choice","fill"].includes(b.type));
      const exercise = block ? { id: randomUUID(), ...block } : null;
      const history = [...turn.history];
      if (body.userText) history.push({ role: "user", text: label(body.userText,500) });
      history.push({ role: "tutor", text: label(parsed.say,500), exercise: block?.prompt });
      Object.assign(result, { step, exerciseId: exercise?.id, version: turn.expected+1, revision: place.revision, verified: !!body.verified });
      db.prepare("INSERT OR REPLACE INTO lesson_progress VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(...key, result.version, step, Number(!!parsed.done), exercise ? JSON.stringify(exercise) : null,
          JSON.stringify(history.slice(-8)), Number(!!body.verified));
      db.prepare("UPDATE lesson_turns SET status='succeeded', response=? WHERE student_id=? AND turn_id=?")
        .run(JSON.stringify(result), student, turn.turnId);
      return step;
    });
  }

  function importPlace(student, input) {
    const place = lessonPlace(input);
    if (!place || findPlace.get(student)) return;
    savePlace.run(student, place.moduleId, place.topicId, label(input.title, 160) || place.topicId, place.level,
      place.step, label(input.phase, 60), label(input.note, 180), now(), null, 0);
  }

  function completeHomework(student, attempt, task, response, parsed, started, status = "succeeded") {
    const at = now();
    transaction(db, () => {
      const saved = saveHomework.run(JSON.stringify(response), status, student, attempt, started);
      if (!saved.changes || !parsed) return;
      addDay.run(student, dayOf(at), 0, 0, 0, Number(parsed.verdict === "correct"), Number(parsed.verdict === "incorrect"), 1);
      storeCheck.run(student, at, label(task, 240), parsed.verdict, Number(parsed.done));
    });
  }

  function prune() {
    for (const [table, column, days] of [
      ["homework_attempts","started_at",90], ["homework_checks","checked_at",90],
      ["study_intervals","end_at",400], ["study_activity","last_at",7], ["lesson_turns","started",30],
      ["password_resets","expires_at",0], ["contact_codes","expires",0], ["reset_delivery","requested",1],
    ]) {
      db.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} < ? LIMIT 500)`).run(now() - days*DAY);
    }
    db.prepare("UPDATE homework_attempts SET status='unknown' WHERE rowid IN (SELECT rowid FROM homework_attempts WHERE status='pending' AND started_at<? LIMIT 500)").run(now()-120000);
  }
  prune();

  return {
    activity, beginLessonTurn, failTurn, recordLesson, importPlace, completeHomework,
    resumeStep(student, input) {
      const saved = progress.get(...keyOf(student, input));
      return saved && !saved.completed ? saved.step : 0;
    },
    homeworkAttempt: (student, attempt) => homeworkAttempt.get(student, attempt),
    claimHomework: (student, attempt, digest) => Boolean(claimHomework.run(student, attempt, digest, now()).changes),
    releaseHomework: (student, attempt) => releaseHomework.run(student, attempt),
    prune,
    stats(student, page = 0) {
      const offset = Number.isSafeInteger(page) && page >= 0 && page <= 10000 ? page * 100 : 0;
      const modulePage = modules.all(student, offset);
      const topicPage = doneTopics.all(student, offset);
      return { days: days.all(student), totals: totals.get(student), topics: topicPage.slice(0,100),
        page:offset/100, more:modulePage.length>100 || topicPage.length>100,
        modules: modulePage.slice(0,100), place: findPlace.get(student) ?? null, homework: checks.all(student) };
    },
  };
}
