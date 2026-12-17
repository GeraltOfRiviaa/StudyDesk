import json
import unittest
from datetime import datetime, timezone

from bson import ObjectId
from pydantic import ValidationError

from models.form import EmptyFormCreate, FormDB, FormMetadataUpdate, FormQuestionsReplace, Question
from models.form_response import Answer, FormAttemptSubmit, FormResponseCreate, FormResult, validate_response_against_form
from models.types import MAX_BSON_INT32, MAX_FORM_OPTIONS, MAX_FORM_QUESTIONS


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)
FORM_ID, USER_ID, OTHER_ID = ObjectId(), ObjectId(), ObjectId()


def question(question_id=1, **overrides):
    return {
        "id": question_id,
        "title": "Pick an answer",
        "input_type": "single_choice",
        "options": [{"id": 1, "answer": "Yes"}, {"id": 2, "answer": "No"}],
        "correct_options": [1],
        **overrides,
    }


def stored_form(*questions):
    return FormDB(
        _id=FORM_ID,
        user_id=USER_ID,
        title="Practice",
        questions=[{**entry, "created_at": NOW, "updated_at": NOW} for entry in questions],
        created_at=NOW,
        updated_at=NOW,
    )


class FormValidationTests(unittest.TestCase):
    def test_empty_form_and_update_semantics(self):
        create = EmptyFormCreate(title="Practice")
        self.assertEqual(create.questions, [])
        self.assertEqual(create.tags, [])
        self.assertIsNone(create.description)
        self.assertIsNone(create.time_to_finish)
        self.assertEqual(EmptyFormCreate(title="Practice", questions=[]).questions, [])
        self.assertEqual(FormMetadataUpdate(title="New title").model_dump(exclude_unset=True), {"title": "New title"})
        self.assertEqual(
            FormMetadataUpdate(description=None, time_to_finish=None).model_dump(exclude_unset=True),
            {"description": None, "time_to_finish": None},
        )
        self.assertEqual(FormQuestionsReplace(expected_questions_version=1, questions=[]).questions, [])
        for invalid in ({}, {"questions": []}, {"title": None}, {"tags": None}, {"questions_version": 2}):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                FormMetadataUpdate.model_validate(invalid)
        for invalid in ({"questions_version": 2}, {"questions": [question()]}):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                EmptyFormCreate(title="Practice", **invalid)

    def test_valid_question_types_and_serialized_field_names(self):
        form = FormQuestionsReplace(
            expected_questions_version=1,
            questions=[
                question(1),
                question(2, input_type="multiple_choice", correct_options=[2, 1]),
                question(3, input_type="true_false", options=[
                    {"id": 1, "answer": "True", "description": "Explanation"},
                    {"id": 2, "answer": "False"},
                ]),
            ],
        )
        questions = json.loads(form.model_dump_json())["questions"]
        self.assertEqual([entry["input_type"] for entry in questions], ["single_choice", "multiple_choice", "true_false"])
        self.assertEqual(questions[1]["correct_options"], [2, 1])
        self.assertEqual(questions[2]["options"][0], {"id": 1, "answer": "True", "description": "Explanation"})

    def test_existing_questions_must_be_complete(self):
        incomplete = {"id": 1, "title": "Incomplete"}
        legacy_option = question(options=[{"id": 1, "title": "Yes"}, {"id": 2, "answer": "No"}])
        for entry in (incomplete, legacy_option):
            with self.subTest(entry=entry), self.assertRaises(ValidationError):
                FormQuestionsReplace(expected_questions_version=1, questions=[entry])

    def test_invalid_question_rules(self):
        cases = (
            (question(input_type="single"), "enum"),
            (question(options=[{"id": 1, "answer": "Yes"}]), "at least 2"),
            (question(options=[{"id": 1, "answer": "Yes"}, {"id": 1, "answer": "No"}]), "option IDs must be unique"),
            (question(input_type="multiple_choice", correct_options=[]), "at least 1"),
            (question(input_type="single_choice", correct_options=[1, 2]), "exactly one correct option"),
            (question(input_type="true_false", correct_options=[1, 2]), "exactly one correct option"),
            (question(input_type="true_false", options=[
                {"id": i, "answer": f"Option {i}"} for i in range(1, 4)
            ]), "exactly two options"),
        )
        for entry, message in cases:
            with self.subTest(entry=entry), self.assertRaisesRegex(ValidationError, message):
                Question.model_validate(entry)

    def test_missing_correct_option_uses_a_stable_validation_code(self):
        with self.assertRaises(ValidationError) as error:
            Question.model_validate(question(correct_options=[3]))
        self.assertEqual(error.exception.errors()[0]["type"], "correct_option_missing")

    def test_duplicate_correct_option_ids_are_rejected_for_multiple_choice(self):
        with self.assertRaises(ValidationError) as error:
            Question.model_validate(question(input_type="multiple_choice", correct_options=[1, 1]))
        self.assertEqual(error.exception.errors()[0]["loc"], ("correct_options",))
        self.assertIn("duplicate", error.exception.errors()[0]["msg"])

    def test_question_ids_are_unique_on_replacement_and_database_load(self):
        entries = [question(), question()]
        for validate in (
            lambda: FormQuestionsReplace(expected_questions_version=1, questions=entries),
            lambda: stored_form(*entries),
        ):
            with self.assertRaisesRegex(ValidationError, "question IDs must be unique"):
                validate()

    def test_local_ids_are_strict_and_fit_bson(self):
        for invalid in ("1", True, 1.0, 0, -1, MAX_BSON_INT32 + 1):
            options = [{"id": invalid, "answer": "Yes"}, {"id": 2, "answer": "No"}]
            for entry in (question(invalid), question(options=options), question(correct_options=[invalid])):
                with self.subTest(entry=entry), self.assertRaises(ValidationError):
                    Question.model_validate(entry)
            for answer in ({"question_id": invalid, "option_ids": []}, {"question_id": 1, "option_ids": [invalid]}):
                with self.subTest(answer=answer), self.assertRaises(ValidationError):
                    Answer.model_validate(answer)
        self.assertEqual(Question.model_validate(question(MAX_BSON_INT32)).id, MAX_BSON_INT32)

    def test_collection_size_limits(self):
        questions = [question(i) for i in range(1, MAX_FORM_QUESTIONS + 1)]
        self.assertEqual(len(FormQuestionsReplace(expected_questions_version=1, questions=questions).questions), MAX_FORM_QUESTIONS)
        with self.assertRaisesRegex(ValidationError, "at most 500"):
            FormQuestionsReplace(expected_questions_version=1, questions=[*questions, question(MAX_FORM_QUESTIONS + 1)])

        options = [{"id": i, "answer": f"Option {i}"} for i in range(1, MAX_FORM_OPTIONS + 1)]
        entry = question(input_type="multiple_choice", options=options, correct_options=list(range(1, 11)))
        self.assertEqual(len(Question.model_validate(entry).correct_options), MAX_FORM_OPTIONS)
        with self.assertRaisesRegex(ValidationError, "at most 10"):
            Question.model_validate({**entry, "options": [*options, {"id": 11, "answer": "Extra"}]})
        with self.assertRaisesRegex(ValidationError, "at most 10"):
            Question.model_validate({**entry, "correct_options": list(range(1, 12))})

    def test_text_limits_and_non_blank_values(self):
        cases = (
            (150, lambda text: EmptyFormCreate(title=text)),
            (600, lambda text: EmptyFormCreate(title="Practice", description=text)),
            (300, lambda text: Question.model_validate(question(title=text))),
            (150, lambda text: Question.model_validate(question(options=[
                {"id": 1, "answer": text}, {"id": 2, "answer": "Other"},
            ]))),
            (600, lambda text: Question.model_validate(question(options=[
                {"id": 1, "answer": "First", "description": text}, {"id": 2, "answer": "Other"},
            ]))),
        )
        for limit, validate in cases:
            validate("x" * limit)
            for invalid in ("", " \t", "x" * (limit + 1)):
                with self.subTest(limit=limit, invalid_length=len(invalid)), self.assertRaises(ValidationError):
                    validate(invalid)

    def test_time_limit_and_stored_question_timestamps(self):
        for value in (1, 36_000):
            self.assertEqual(EmptyFormCreate(title="Practice", time_to_finish=value).time_to_finish, value)
        for value in (0, 36_001, "1", True, 1.0):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                EmptyFormCreate(title="Practice", time_to_finish=value)

        form = stored_form(question())
        self.assertEqual(form.id, str(FORM_ID))
        self.assertEqual(form.model_dump(by_alias=True)["_id"], str(FORM_ID))
        self.assertEqual(form.questions_version, 1)
        self.assertEqual(form.questions[0].created_at, NOW)
        self.assertEqual(form.questions[0].updated_at, NOW)
        for timestamps in ({}, {"created_at": NOW.replace(tzinfo=None), "updated_at": NOW}):
            with self.subTest(timestamps=timestamps), self.assertRaises(ValidationError):
                FormDB.model_validate({**form.model_dump(), "questions": [{**question(), **timestamps}]})


class FormResponseValidationTests(unittest.TestCase):
    def setUp(self):
        self.form = stored_form(
            question(3, input_type="true_false"),
            question(1),
            question(2, input_type="multiple_choice", options=[
                {"id": 3, "answer": "Third"}, {"id": 4, "answer": "Fourth"},
            ], correct_options=[3, 4]),
        )

    def validate(self, answers, *, version=1, form_id=FORM_ID, user_id=USER_ID):
        response = FormResponseCreate(questions_version=version, answers=answers)
        validate_response_against_form(response, self.form, form_id=form_id, user_id=user_id)

    def test_valid_selections_and_unanswered_questions(self):
        self.validate([
            {"question_id": 1, "option_ids": [2]},
            {"question_id": 2, "option_ids": [3, 4]},
            {"question_id": 3, "option_ids": []},
        ], form_id=str(FORM_ID).upper(), user_id=str(USER_ID))
        self.validate([])
        self.form = stored_form()
        self.validate([])

    def test_form_and_owner_are_checked_independently_of_answers(self):
        with self.assertRaisesRegex(ValueError, "form_id does not match"):
            self.validate([], form_id=OTHER_ID)
        with self.assertRaisesRegex(ValueError, "user_id does not match"):
            self.validate([], user_id=OTHER_ID)

    def test_stale_responses_and_invalid_selections(self):
        for question_id, selected, message in (
            (4, [], "unknown question ID 4"),
            (2, [1], "option ID 1 does not belong to question 2"),
            (1, [1, 2], "at most one selected option"),
            (3, [1, 2], "at most one selected option"),
        ):
            with self.subTest(question_id=question_id, selected=selected), self.assertRaisesRegex(ValueError, message):
                self.validate([{"question_id": question_id, "option_ids": selected}])

        self.form = FormDB.model_validate({**self.form.model_dump(), "questions_version": 2})
        with self.assertRaisesRegex(ValueError, "questions_version"):
            self.validate([], version=1)
        self.validate([], version=2)

    def test_response_structure_bounds_and_serialization(self):
        options = list(range(1, MAX_FORM_OPTIONS + 1))
        answers = [{"question_id": i, "option_ids": options} for i in range(1, MAX_FORM_QUESTIONS + 1)]
        response = FormAttemptSubmit(answers=answers)
        self.assertEqual(json.loads(response.model_dump_json())["answers"][0]["option_ids"], options)
        for invalid in (
            {"answers": [*answers, {"question_id": 501, "option_ids": []}]},
            {"answers": [answers[0], answers[0]]},
            {"answers": [{"question_id": 1, "option_ids": [1, 1]}]},
            {"answers": [{"question_id": 1, "option_ids": [*options, 11]}]},
            {"answers": [{"question_id": 1, "option_id": 1}]},
            {"user_id": USER_ID},
            {"form_id": FORM_ID},
            {"time_taken": 5},
            {"finish_time": 0},
            {"questions_version": 1},
            {"score": 100},
        ):
            with self.subTest(fields=tuple(invalid)), self.assertRaises(ValidationError):
                FormAttemptSubmit.model_validate({"answers": [], **invalid})
        for value in ("1", True, 1.0, MAX_BSON_INT32 + 1):
            with self.subTest(value=value):
                with self.assertRaises(ValidationError):
                    FormResponseCreate(questions_version=value, answers=[])
                with self.assertRaises(ValidationError):
                    FormResponseCreate(questions_version=1, answers=[], finish_time=value)
        with self.assertRaises(ValidationError):
            FormResponseCreate(questions_version=0, answers=[])
        with self.assertRaises(ValidationError):
            FormResponseCreate(questions_version=1, answers=[], finish_time=-1)
        with self.assertRaises(ValidationError):
            FormResponseCreate(answers=[])

    def test_legacy_response_has_public_id_and_no_invented_breakdown(self):
        response_id = ObjectId()
        response = FormResult(
            _id=response_id, form_id=FORM_ID, user_id=USER_ID,
            answers=[{"question_id": 1, "option_ids": []}], score=0, created_at=NOW,
        )
        document = response.model_dump(by_alias=True)
        self.assertEqual(document["id"], str(response_id))
        self.assertEqual(document["form_id"], str(FORM_ID))
        self.assertNotIn("user_id", document)
        self.assertIsNone(response.questions_version)
        self.assertIsNone(response.questions)
        self.assertIsNone(response.finish_time)
