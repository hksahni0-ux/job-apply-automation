"""Extra job sources (one module per applicant tracking system). Each module
exposes ATS, fetch(token), probe(slug), discover() and APPLY (the
jobbot/apply/dom_form.py config, or None when its forms can't be filled
automatically); jobbot/boards.py registers the ones that can be applied to."""
