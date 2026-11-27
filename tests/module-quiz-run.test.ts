import { describe, expect, it } from "vitest";
import { emptyModuleQuizRun, recordModuleQuizAnswer, restoreModuleQuizRun } from "../lib/module-quiz-run";

const feedback = { correct: true, answer: "A", explanation: "Supported by the official source." };
const question = (id: string) => ({ id, module_id: "facilities", question: "Court dimensions?", options: ["A", "B", "C", "D"] });

describe("module quiz recovery", () => {
  it("records ten distinct successful answers without counting retry responses twice", () => {
    let run = { ...emptyModuleQuizRun(), started: true };
    for (let index = 0; index < 10; index++) {
      run = { ...run, question: question(String(index)), feedback: null };
      run = recordModuleQuizAnswer(run, String(index), feedback);
      run = recordModuleQuizAnswer(run, String(index), feedback);
      expect(run.answered).toHaveLength(index + 1);
    }
    expect(restoreModuleQuizRun(JSON.stringify(run), "facilities").answered).toHaveLength(10);
  });

  it("restores the selected answer and question after a failed submission or refresh", () => {
    const run = { ...emptyModuleQuizRun(), started: true, question: question("one"), selectedAnswer: "B" };
    expect(restoreModuleQuizRun(JSON.stringify(run), "facilities")).toEqual(run);
    expect(recordModuleQuizAnswer(run, "another-module", feedback)).toEqual(run);
  });

  it("discards incompatible, corrupt, cross-module and duplicate-question snapshots", () => {
    const run = { ...emptyModuleQuizRun(), started: true, question: question("one"), answered: [{ questionId: "one", correct: true }, { questionId: "one", correct: true }] };
    for (const value of ["not json", JSON.stringify({ ...run, version: 0 }), JSON.stringify(run), JSON.stringify({ ...run, answered: [], question: { ...question("one"), module_id: "libero" } })]) {
      expect(restoreModuleQuizRun(value, "facilities")).toEqual(emptyModuleQuizRun());
    }
  });
});
