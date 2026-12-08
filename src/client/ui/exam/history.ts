import type { ExamAttempt } from "../../../shared/exams.ts";
import { attemptStats, examDateLabel, examTimeLabel } from "../../core/exam/stats.ts";

function historyRow(doc: Document, attempt: ExamAttempt): HTMLLIElement {
  const { correct, total, percent } = attemptStats(attempt);
  const item = doc.createElement("li");
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "history-row";
  button.dataset["examId"] = attempt.id;
  const label = doc.createElement("span");
  label.className = "history-stem";
  label.textContent = attempt.label;
  const score = doc.createElement("strong");
  score.textContent = `${String(correct)}/${String(total)} · ${String(percent)}%`;
  const meta = doc.createElement("span");
  meta.className = "history-meta";
  meta.textContent = `${examDateLabel(attempt)} · ${examTimeLabel(attempt)}`;
  button.append(label, score, meta);
  item.append(button);
  return item;
}

/** Lists completed exams, newest first; choosing one calls `open` with its ID. */
export function createExamHistory(list: HTMLElement, empty: HTMLElement, open: (examId: string) => void) {
  list.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-exam-id]") : null;
    const examId = button instanceof HTMLButtonElement ? button.dataset["examId"] : undefined;
    if (examId) open(examId);
  });
  return {
    render(attempts: readonly ExamAttempt[]): void {
      empty.hidden = attempts.length > 0;
      list.replaceChildren(...attempts.map(attempt => historyRow(list.ownerDocument, attempt)));
    }
  };
}
