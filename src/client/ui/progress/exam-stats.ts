import type { ExamAttempt } from "../../../shared/exams.ts";
import { attemptStats, examDateLabel, examSummary, examTime } from "../../core/exam/stats.ts";
import type { Dom } from "../dom.ts";

function examRow(doc: Document, attempt: ExamAttempt): HTMLTableRowElement {
  const { correct, total, percent, unanswered } = attemptStats(attempt);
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

/** Shows the exam summary and log, newest first; both stay hidden until an exam is completed. */
export function renderExamStats(dom: Dom, attempts: readonly ExamAttempt[]): void {
  const summary = examSummary(attempts);
  dom["exam-metrics"].hidden = summary === null;
  dom["exam-log"].hidden = summary === null;
  if (summary) {
    dom["exam-taken"].textContent = summary.taken;
    dom["exam-average"].textContent = summary.average;
    dom["exam-best-latest"].textContent = summary.bestLatest;
    dom["exam-pace"].textContent = summary.pace;
  }
  const doc = dom["exam-log-rows"].ownerDocument;
  dom["exam-log-rows"].replaceChildren(...attempts.map(attempt => examRow(doc, attempt)));
}

export function bindExamLog(dom: Dom, openReview: (examId: string) => void): void {
  dom["exam-log-rows"].addEventListener("click", event => {
    const row = event.target instanceof Element ? event.target.closest("tr[data-exam-id]") : null;
    const examId = row instanceof HTMLTableRowElement ? row.dataset["examId"] : undefined;
    if (examId) openReview(examId);
  });
}
