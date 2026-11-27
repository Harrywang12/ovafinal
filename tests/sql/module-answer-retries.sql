-- Run against a migrated database with at least one learner. Every test write
-- is rolled back, including any attempts and question records.
begin;
do $$
declare
  learner_id uuid;
  question_id uuid := gen_random_uuid();
  failure_question_id uuid := gen_random_uuid();
  attempt_count integer;
begin
  select id into learner_id from auth.users limit 1;
  if learner_id is null then raise exception 'A learner is required for this transactional integration test'; end if;
  insert into public.generated_quiz_questions(id, user_id, scope, module_id, question_data)
    values (question_id, learner_id, 'module', 'facilities', '{"options":["A","B","C","D"],"answer":"A"}'::jsonb),
      (failure_question_id, learner_id, 'module', 'facilities', '{"options":["A","B","C","D"],"answer":"A"}'::jsonb);

  perform public.record_module_quiz_answer(learner_id, 'facilities', question_id, 'beginner', 'A');
  perform public.record_module_quiz_answer(learner_id, 'facilities', question_id, 'beginner', 'A');
  select count(*) into attempt_count from public.module_quiz_attempts where generated_question_id = question_id;
  if attempt_count <> 1 then raise exception 'A retry created duplicate credit'; end if;
  begin
    perform public.record_module_quiz_answer(learner_id, 'facilities', question_id, 'beginner', 'B');
    raise exception 'A different answer was accepted on retry';
  exception when raise_exception then
    if sqlerrm <> 'Question has already been answered with a different answer' then raise; end if;
  end;
  begin
    perform public.record_module_quiz_answer(gen_random_uuid(), 'facilities', question_id, 'beginner', 'A');
    raise exception 'Another user could submit this question';
  exception when raise_exception then
    if sqlerrm <> 'Question not found' then raise; end if;
  end;
  begin
    perform public.record_module_quiz_answer(learner_id, 'facilities', failure_question_id, 'invalid-level', 'A');
    raise exception 'Expected an attempt insert failure';
  exception when check_violation then null;
  end;
  if exists(select 1 from public.generated_quiz_questions where id = failure_question_id and answered_at is not null)
    or exists(select 1 from public.module_quiz_attempts where generated_question_id = failure_question_id)
    then raise exception 'A failed insert consumed the question'; end if;
  perform public.record_module_quiz_answer(learner_id, 'facilities', failure_question_id, 'beginner', 'A');
end;
$$;
rollback;
