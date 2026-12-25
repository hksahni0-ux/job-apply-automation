"""Apply to one queued job end to end:
questions -> answers (skip if a required one can't be answered truthfully)
-> tailored CV + cover letter (with ATS score) -> fill form -> submit -> verify."""
import os
import traceback

from .. import materials as mat
from ..answers import answer_all
from ..util import LLMUnavailable
from . import dom_form, greenhouse
from .common import Outcome


def apply_one(page, llm, job, profile, facts, dry_run):
    """Returns dict(status, detail, materials, answers, screenshot)."""
    result = {"status": "failed", "detail": "", "materials": None, "answers": {}, "screenshot": None, "pending": []}
    try:
        if dom_form.is_multistep(job["ats"]):
            return _apply_steps(page, llm, job, profile, facts, dry_run, result)
        if job["ats"] == "greenhouse":
            questions, _ = greenhouse.questions_for(job)
        else:
            dom_form.open_form(page, job)
            questions = dom_form.read_questions(page, job["ats"])
        if not questions:
            raise Outcome("failed", "no form fields found")

        answers = _answer(llm, questions, profile, facts, job, result)

        m = mat.build(llm, profile, job)
        result["materials"] = m
        shot = os.path.join(m["dir"], "form.png")
        if job["ats"] == "greenhouse":
            status, detail, shot = greenhouse.fill_and_submit(page, job, questions, answers, m, profile, dry_run, shot)
        else:
            status, detail, shot = dom_form.fill_and_submit(page, job, questions, answers, m, profile, dry_run, shot)
        result.update(status=status, detail=detail, screenshot=shot)
    except Outcome as o:
        result.update(status=o.status, detail=o.detail)
    except LLMUnavailable as e:
        result.update(status="llm_down", detail=str(e)[:300])
    except Exception as e:  # noqa: BLE001 -- one bad job must never stop the daily run
        result.update(status="failed", detail=f"{e.__class__.__name__}: {str(e)[:300]}")
        traceback.print_exc()
    return result


def _answer(llm, questions, profile, facts, job, result):
    """Answers for these questions; stops the application (needs_manual) when a
    required one can't be answered truthfully, keeping it for the user to answer."""
    answers, unanswered = answer_all(llm, questions, profile, facts, job)
    result["answers"].update({q["label"][:120]: answers.get(q["key"]) for q in questions})
    if unanswered:
        # Kept with their type and options so the dashboard can ask the user;
        # once they're answered the job is re-queued.
        result["pending"] = [{k: q.get(k) for k in ("key", "label", "type", "options", "description", "required")}
                             for q in questions if q["label"] in unanswered]
        raise Outcome("needs_manual", "required questions without a safe answer: "
                      + " | ".join(u[:90] for u in unanswered[:5]))
    return answers


def _apply_steps(page, llm, job, profile, facts, dry_run, result):
    """Forms split over several pages ("next step"): the CV and letter are made
    first (step 1 usually uploads the CV), then each step's visible questions are
    answered, filled in, and the form moves on; the last step is submitted."""
    try:
        dom_form.open_form(page, job)
        m = mat.build(llm, profile, job)
        result["materials"] = m
        shot = os.path.join(m["dir"], "form.png")
        max_steps = dom_form.ATS[job["ats"]].get("max_steps", dom_form.MAX_STEPS)
        for step in range(max_steps):
            questions = dom_form.read_questions(page, job["ats"], m)
            if questions:
                answers = _answer(llm, questions, profile, facts, job, result)
                dom_form.fill_fields(page, job, questions, answers, m, profile)
            elif step == 0:
                raise Outcome("failed", "no form fields found")
            if not dom_form.next_step(page, job["ats"]):
                break
        else:
            raise Outcome("failed", f"form still had a next step after {max_steps}")
        status, detail, shot = dom_form.submit_form(page, job, dry_run, shot)
        result.update(status=status, detail=detail, screenshot=shot)
    except Outcome as o:
        result.update(status=o.status, detail=o.detail)
    except LLMUnavailable as e:
        result.update(status="llm_down", detail=str(e)[:300])
    except Exception as e:  # noqa: BLE001
        result.update(status="failed", detail=f"{e.__class__.__name__}: {str(e)[:300]}")
        traceback.print_exc()
    return result
