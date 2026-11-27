begin;

-- Nullable for historical attempts. A generated question can earn credit once.
alter table public.module_quiz_attempts add column generated_question_id uuid;
create unique index module_quiz_attempts_generated_question_unique
  on public.module_quiz_attempts (generated_question_id) where generated_question_id is not null;

create function public.record_module_quiz_answer(
  input_user_id uuid, input_module_id text, input_question_id uuid,
  input_question_level text, input_selected_option text
) returns void language plpgsql set search_path = public as $$
declare
  stored public.generated_quiz_questions%rowtype;
  existing public.module_quiz_attempts%rowtype;
begin
  select * into stored from public.generated_quiz_questions
    where id = input_question_id and user_id = input_user_id
      and scope = 'module' and module_id = input_module_id
    for update;
  if not found then raise exception 'Question not found'; end if;
  if not ((stored.question_data->'options') ? input_selected_option) then
    raise exception 'Selected answer is not a valid option';
  end if;
  if stored.answered_at is not null then
    select * into existing from public.module_quiz_attempts where generated_question_id = stored.id;
    if found and existing.selected_option = input_selected_option then return; end if;
    raise exception 'Question has already been answered with a different answer';
  end if;
  insert into public.module_quiz_attempts (user_id, module_id, question_level, question, selected_option, correct, generated_question_id)
    values (input_user_id, input_module_id, input_question_level, stored.question_data,
      input_selected_option, input_selected_option = stored.question_data->>'answer', stored.id);
  update public.generated_quiz_questions set answered_at = now() where id = stored.id;
end;
$$;
revoke all on function public.record_module_quiz_answer(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_module_quiz_answer(uuid, text, uuid, text, text) to service_role;
notify pgrst, 'reload schema';
commit;
