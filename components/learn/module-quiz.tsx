"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Lightbulb, Loader2, RefreshCw, XCircle } from "lucide-react";
import Link from "next/link";
import type { Module } from "../../lib/module-content";
import { useSupabaseAuth } from "../../lib/useSupabaseAuth";
import { MODULE_PASS_CORRECT_REQUIREMENT, MODULE_PASS_QUESTION_REQUIREMENT, questionLevelLabel, type ModuleProgressSummary } from "../../lib/learning";
import { emptyModuleQuizRun, moduleFeedbackSchema, moduleQuestionSchema, recordModuleQuizAnswer, restoreModuleQuizRun, type ModuleQuizRun } from "../../lib/module-quiz-run";

interface ModuleQuizProps { module: Module; nextModule?: Module; progress?: ModuleProgressSummary | null }

export function ModuleQuiz(props: ModuleQuizProps) {
  const { session } = useSupabaseAuth();
  if (!session) return <p className="text-muted" role="status">Loading your quiz…</p>;
  return <ModuleQuizSession key={`${session.user.id}:${props.module.id}`} {...props} userId={session.user.id} accessToken={session.access_token} />;
}

function ModuleQuizSession({ module, nextModule, progress, userId, accessToken }: ModuleQuizProps & { userId: string; accessToken: string }) {
  const queryClient = useQueryClient();
  const storageKey = `module-quiz:v1:${userId}:${module.id}`;
  const [run, setRun] = useState<ModuleQuizRun>(emptyModuleQuizRun);
  const [ready, setReady] = useState(false);
  const runRef = useRef(run);
  const loadController = useRef<AbortController | null>(null);

  useEffect(() => {
    let restored = emptyModuleQuizRun();
    try { restored = restoreModuleQuizRun(sessionStorage.getItem(storageKey), module.id); } catch { /* Storage may be disabled. */ }
    runRef.current = restored;
    setRun(restored);
    setReady(true);
    return () => { loadController.current?.abort(); };
  }, [storageKey, module.id]);

  function updateRun(update: (current: ModuleQuizRun) => ModuleQuizRun) {
    const next = update(runRef.current);
    runRef.current = next;
    // A submission can finish after a learner switches lesson tabs.
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the quiz usable without storage. */ }
    setRun(next);
  }

  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` };
  const loadQuiz = useMutation({
    mutationFn: async () => {
      loadController.current?.abort();
      const controller = new AbortController();
      loadController.current = controller;
      const res = await fetch("/api/learn/module-question", { method: "POST", headers, signal: controller.signal, body: JSON.stringify({ module_id: module.id }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || "Unable to load a question. Please try again.");
      const question = moduleQuestionSchema.parse(data);
      if (question.module_id !== module.id) throw new Error("This question belongs to another module. Please try again.");
      if (runRef.current.answered.some((answer) => answer.questionId === question.id)) throw new Error("This question has already been answered. Please try again.");
      return question;
    },
    onSuccess: (question) => updateRun((current) => ({ ...current, question, selectedAnswer: null, feedback: null })),
  });

  const saveAttempt = useMutation({
    mutationFn: async (payload: { question_id: string; selected_option: string }) => {
      const res = await fetch("/api/learn/module-attempt", { method: "POST", headers, body: JSON.stringify({ module_id: module.id, ...payload }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || "Unable to save your answer. Please try again.");
      return moduleFeedbackSchema.parse(data);
    },
    onSuccess: (feedback, payload) => {
      updateRun((current) => recordModuleQuizAnswer(current, payload.question_id, feedback));
      queryClient.invalidateQueries({ queryKey: ["learn-progress"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  const complete = run.answered.length === MODULE_PASS_QUESTION_REQUIREMENT;
  const correctCount = run.answered.filter((answer) => answer.correct).length;
  const locked = run.started && !complete;
  const quiz = run.question;
  const feedback = run.feedback;

  function startQuiz() {
    saveAttempt.reset();
    updateRun(() => ({ ...emptyModuleQuizRun(), started: true }));
    loadQuiz.mutate();
  }

  function submitAnswer(answer: string) {
    if (!quiz || feedback || saveAttempt.isPending || loadQuiz.isPending || complete) return;
    updateRun((current) => ({ ...current, selectedAnswer: answer }));
    saveAttempt.mutate({ question_id: quiz.id, selected_option: answer });
  }

  return <div>
    <section className="card border-2 border-primary/10 p-5 sm:p-8" aria-label="Module quiz">
      <div className="mb-6 flex items-center gap-4">
        <Lightbulb size={30} style={{ color: module.color }} aria-hidden="true" />
        <div><p className="text-xs font-semibold uppercase tracking-wider text-muted">Tracked knowledge check</p><h3 className="text-2xl font-display font-bold text-primary">Module Quiz</h3></div>
      </div>
      <p className="mb-5 text-sm text-muted">10 questions about {module.title}. Finish all 10 once you start. A score of {MODULE_PASS_CORRECT_REQUIREMENT}/10 earns a passing mark.</p>
      <div className="mb-6 grid gap-3 sm:grid-cols-3" aria-live="polite">
        <div className="rounded-xl border border-border bg-surface p-3"><p className="text-xs text-muted">This quiz</p><p className="font-bold text-primary">{run.answered.length}/10 answered</p></div>
        <div className="rounded-xl border border-border bg-surface p-3"><p className="text-xs text-muted">Quiz score</p><p className="font-bold text-primary">{correctCount}/{run.answered.length} correct</p></div>
        <div className="rounded-xl border border-border bg-surface p-3"><p className="text-xs text-muted">Module record</p><p className="font-bold text-primary">{progress?.passed ? "Passed" : "7/10 to pass"}</p></div>
      </div>
      {!run.started && <div className="py-5 text-center"><button type="button" onClick={startQuiz} disabled={!ready} className="pill text-white"><Lightbulb size={18} />Start Quiz</button></div>}
      {ready && run.started && !quiz && !loadQuiz.isPending && !loadQuiz.isError && <button type="button" onClick={() => loadQuiz.mutate()} className="pill text-white">Resume quiz</button>}
      {complete && <div role="status" className="mb-6 rounded-xl border border-border bg-surface p-5"><h4 className="font-bold text-primary">Quiz complete</h4><p className="mt-2">You answered all 10 questions. Your score: {correctCount}/10 ({correctCount * 10}%). {correctCount >= MODULE_PASS_CORRECT_REQUIREMENT ? "Passing score achieved." : "You can continue and return for more practice."}</p><button type="button" className="btn-secondary inline-flex items-center gap-2 px-4 py-3 text-sm font-bold text-primary mt-4" onClick={startQuiz}><RefreshCw size={16} />Start a new quiz</button></div>}
      {loadQuiz.isPending && <p role="status" className="my-6 flex items-center justify-center gap-3 text-muted"><Loader2 className="animate-spin" size={22} />Preparing question {run.answered.length + 1} of 10…</p>}
      {loadQuiz.isError && <div role="alert" className="my-5 rounded-xl border border-red-200 bg-red-50 p-4"><p>{(loadQuiz.error as Error).message}</p><button type="button" className="btn-secondary inline-flex items-center gap-2 px-4 py-3 text-sm font-bold text-primary mt-3" onClick={() => loadQuiz.mutate()}>Retry loading question</button></div>}
      {quiz && !loadQuiz.isPending && <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3 text-xs font-bold uppercase tracking-wider text-muted"><span>Question {feedback ? run.answered.length : run.answered.length + 1} of 10</span>{quiz.question_level && <span>{questionLevelLabel(quiz.question_level)}</span>}</div>
        <p className="text-lg font-semibold leading-relaxed text-primary">{quiz.question}</p>
        <div className="space-y-3">{quiz.options.map((option, index) => {
          const selected = run.selectedAnswer === option;
          const correct = feedback?.answer === option;
          return <button type="button" key={option} onClick={() => submitAnswer(option)} disabled={!!feedback || saveAttempt.isPending || complete} aria-pressed={selected}
            className={`flex w-full items-center gap-3 rounded-xl border-2 p-4 text-left transition-colors ${feedback && correct ? "border-green-500 bg-green-50" : feedback && selected ? "border-red-500 bg-red-50" : selected ? "border-primary bg-primary/5" : "border-border bg-white hover:border-primary/30"}`}>
            <span className="font-bold">{String.fromCharCode(65 + index)}</span><span className="flex-1">{option}</span>{feedback && correct ? <CheckCircle2 size={18} className="text-green-700" /> : feedback && selected ? <XCircle size={18} className="text-red-700" /> : null}
          </button>;
        })}</div>
        {saveAttempt.isPending && <p role="status" className="text-sm text-muted">Saving your answer…</p>}
        {saveAttempt.isError && !feedback && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4"><p>{(saveAttempt.error as Error).message}</p><button type="button" className="btn-secondary inline-flex items-center gap-2 px-4 py-3 text-sm font-bold text-primary mt-3" onClick={() => run.selectedAnswer && submitAnswer(run.selectedAnswer)}>Retry saving answer</button></div>}
        {feedback && <div className={`rounded-xl border p-5 ${feedback.correct ? "border-green-200 bg-green-50" : "border-red-200 bg-red-50"}`}><p className="mb-2 font-bold">{feedback.correct ? "Correct" : "Incorrect"}</p><p className="text-sm leading-6">{feedback.explanation}</p>{feedback.rule_reference && <p className="mt-3 text-xs font-bold">{feedback.rule_reference}</p>}{feedback.source_excerpt && <p className="mt-2 text-xs leading-5">{feedback.source_title ? `${feedback.source_title}: ` : ""}{feedback.source_excerpt}</p>}</div>}
        {feedback && !complete && <button type="button" onClick={() => { saveAttempt.reset(); loadQuiz.mutate(); }} className="pill text-white">Next question<ArrowRight size={16} /></button>}
      </div>}
    </section>
    {nextModule && <nav aria-label="Next module" className="mt-8 border-t border-border pt-6">
      {locked ? <><button type="button" disabled className="btn-secondary inline-flex items-center gap-2 px-4 py-3 text-sm font-bold text-primary opacity-60">Next: {nextModule.title}<ArrowRight size={16} /></button><p className="mt-3 text-sm text-muted">Answer {10 - run.answered.length} more {run.answered.length === 9 ? "question" : "questions"} to finish this quiz and continue.</p></> : <Link href={`/learn/${nextModule.id}`} className="pill inline-flex text-white">Next: {nextModule.title}<ArrowRight size={16} /></Link>}
    </nav>}
  </div>;
}
