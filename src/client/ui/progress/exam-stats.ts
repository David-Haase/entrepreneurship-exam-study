import type { ExamAttempt } from "../../../shared/exams.ts";
import { attemptStats, examDateLabel, examTime, type ExamScoring } from "../../core/exam/stats.ts";
import type { Dom } from "../dom.ts";

function examRow(doc: Document, attempt: ExamAttempt, scoring: ExamScoring): HTMLTableRowElement {
  const { correct, total, percent, unanswered } = attemptStats(attempt, scoring);
  const { used, overtime } = examTime(attempt);
  const row = doc.createElement("tr");
  row.dataset["examId"] = attempt.id;
  const date = doc.createElement("th");
  date.scope = "row";
  const open = doc.createElement("button");
  open.type = "button";
  open.className = "text-button";
  open.textContent = examDateLabel(attempt);
  date.append(open);
  row.append(date);
  for (const value of [attempt.label, `${String(correct)}/${String(total)}`, `${String(percent)}%`]) {
    row.insertCell().textContent = value;
  }
  const time = row.insertCell();
  time.textContent = used;
  if (overtime) {
    const late = doc.createElement("span");
    late.className = "exam-overtime";
    late.textContent = overtime;
    time.append(" ", late);
  }
  row.insertCell().textContent = String(unanswered);
  return row;
}

/** Lists completed exams, newest first; the log stays hidden until an exam is completed. */
export function renderExamStats(dom: Dom, attempts: readonly ExamAttempt[], scoring: ExamScoring): void {
  dom["exam-log"].hidden = attempts.length === 0;
  const doc = dom["exam-log-rows"].ownerDocument;
  dom["exam-log-rows"].replaceChildren(...attempts.map(attempt => examRow(doc, attempt, scoring)));
}

export function bindExamLog(dom: Dom, openReview: (examId: string) => void): void {
  dom["exam-log-rows"].addEventListener("click", event => {
    const row = event.target instanceof Element ? event.target.closest("tr[data-exam-id]") : null;
    const examId = row instanceof HTMLTableRowElement ? row.dataset["examId"] : undefined;
    if (examId) openReview(examId);
  });
}
