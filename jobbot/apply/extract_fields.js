(sel) => {
  const txt = e => (e ? (e.innerText || e.textContent || '') : '').replace(/\s+/g, ' ').trim();
  return Array.from(document.querySelectorAll(sel)).map((c, i) => {
    c.setAttribute('data-jobbot-idx', String(i));
    // Search boxes are helpers (e.g. a phone field's country search), not answers.
    const ctrls = Array.from(c.querySelectorAll('input, textarea, select')).filter(e => !['hidden', 'submit', 'search'].includes(e.type) && !e.disabled && !e.hasAttribute('data-jobbot-skip'));
    // The question's own label: aria-labelledby on the group/control (Workable, Ashby), then the
    // ATS-specific label classes, then a <label> that isn't an option or a "Choose file" button.
    const byAria = (el) => {
      const ids = (el && el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      const t = ids.length ? document.getElementById(ids[0]) : null;
      return t && txt(t) ? t : null;
    };
    const group = c.querySelector('[role=radiogroup], fieldset, [role=group]');
    const lab = byAria(group) || byAria(ctrls[0])
      || c.querySelector('.application-label, label.ashby-application-form-question-title, legend, '
                         + '.careers-radiobutton__component-label, .careers-file-input__instruction-label')  // Hireology
      || (ctrls[0] && ctrls[0].id && c.querySelector(`label[for="${ctrls[0].id}"]:not([role=button])`))
      || Array.from(c.querySelectorAll('label')).find(l => !l.querySelector('input[type=radio], input[type=checkbox]') && l.getAttribute('role') !== 'button')
      || c.querySelector('.text');
    const radios = ctrls.filter(e => e.type === 'radio'), checks = ctrls.filter(e => e.type === 'checkbox');
    const optLabel = e => txt(e.closest('label')) || txt(c.querySelector(`label[for="${e.id}"]`)) || e.value;
    const buttons = Array.from(c.querySelectorAll('button')).map(txt).filter(Boolean);
    let type = 'unknown', options = [];
    const file = ctrls.find(e => e.type === 'file');
    const sel = ctrls.find(e => e.tagName === 'SELECT');
    const ta = ctrls.find(e => e.tagName === 'TEXTAREA');
    const combo = ctrls.find(e => e.getAttribute('role') === 'combobox');
    const text = ctrls.find(e => e.tagName === 'INPUT' && ['text', 'email', 'tel', 'url', 'number', ''].includes(e.type));
    // A dropdown widget that isn't a <select> (react-widgets: div[role=combobox]); dom_form.prime_dropdowns
    // opened it once and stored its options in data-jobbot-options.
    const widget = c.querySelector('[role=combobox]:not(input)[data-jobbot-options]');
    if (file) type = 'file';
    else if (radios.length) { type = 'select'; options = radios.map(optLabel); }
    else if (checks.length > 1) { type = 'multiselect'; options = checks.map(optLabel); }
    // Ashby's Yes/No questions are two buttons backed by a hidden checkbox: a question, not a tick-box.
    else if (buttons.length === 2 && buttons.every(b => /^(yes|no)$/i.test(b))) { type = 'select'; options = buttons; }
    else if (checks.length === 1) { type = 'checkbox'; }
    else if (sel) { type = 'select'; options = Array.from(sel.options).filter(o => o.value).map(o => txt(o)); }
    else if (ta) type = 'textarea';
    else if (combo) type = 'combobox';
    else if (widget) { type = 'select'; options = JSON.parse(widget.getAttribute('data-jobbot-options') || '[]'); }
    else if (text) type = 'text';
    // Personio and others end labels with "* (required)" / "*Required".
    const REQ_TAIL = /\s*(?:[*✱]\s*\(\s*required\s*\)|[*✱]\s*required|\(\s*required\s*\))\s*$/i;
    const labelRaw = txt(lab);
    const required = REQ_TAIL.test(labelRaw) || /[*✱]\s*$/.test(labelRaw) || /[*✱]/.test(labelRaw.slice(-3)) || /^\s*\*/.test(txt(c))
      || ctrls.some(e => e.required || e.getAttribute('aria-required') === 'true')
      || !!c.querySelector('.required, [class*="_required"], [class*="required"]');
    // A placeholder like "MM/YYYY" tells the expected format.
    const ph = (text || ta || {}).placeholder || '';
    return { idx: i, label: labelRaw.replace(REQ_TAIL, '').replace(/[*✱]\s*$/, '').trim(), type, options, required,
             hint: /[A-Z]{2}|\d|format|e\.g\./i.test(ph) ? ph.slice(0, 60) : '',
             names: ctrls.map(e => e.name || e.id).slice(0, 4), visible: !!(c.offsetWidth || c.offsetHeight) };
  });
}
