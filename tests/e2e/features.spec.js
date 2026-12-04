// Browser tests for Tailor, fitting on pages and importing a CV. They run as a guest, so they pass both
// against scripts/serve.mjs (no API) and against the Docker container (with the API, signed out).
import { test, expect } from '@playwright/test';

const expectedNoise = msg => /profile\.local\.js|Failed to load resource.*40[14]/.test(msg);

test.beforeEach(async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('craftfolio.ui', '{"form":true,"coach":true}'));
  const errors = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !expectedNoise(m.text())) errors.push(`console: ${m.text()}`); });
  testInfo.errors_seen = errors;
  await page.goto('/');
  await expect(page.locator('.hero h1')).toBeVisible();
});

// eslint-disable-next-line no-empty-pattern -- Playwright requires an object pattern for fixtures
test.afterEach(async ({}, testInfo) => {
  expect(testInfo.errors_seen, 'no script errors during the test').toEqual([]);
});

const JOB_AD = 'Senior Product Designer, Design Systems (Remote) at Contoso. You lead research-driven redesigns, own our component library and design system, run usability testing and partner with engineering. Requirements: Figma, design systems, accessibility (WCAG), user research, prototyping.';
const CV_TEXT = 'Alex Morgan\nBackend Engineer\nalex.morgan@example.com\n\nExperience\nSenior Backend Engineer\nParcelly\n2021 - Present\n- Built a shipment-tracking API\n\nSkills\nGo, Python, Redis';
const cvFile = () => ({ name: 'alex.txt', mimeType: 'text/plain', buffer: Buffer.from(CV_TEXT) });

async function loadSamples(page) {
  await page.goto('/#documents');
  await page.locator('[data-act="samples"]').click();
  await expect(page.locator('.doc-card')).toHaveCount(2);
}

/** A made-up AI answer for the sample CV: a reordered first job, a skill order, a three-paragraph letter. */
async function sampleAnswer(page, cvId) {
  const jobs = await page.evaluate(async id => (await import('/js/store.js')).store.get(id).experience.map(e => ({ id: e.id, bullets: e.bullets.split('\n') })), cvId);
  return JSON.stringify({
    job: { company: 'Contoso', role: 'Senior Product Designer' },
    headline: 'Senior Product Designer',
    summary: 'Product designer with **7 years** of experience in B2B SaaS, leading research-driven redesigns and design systems.',
    experience: [{ id: jobs[0].id, bullets: [...jobs[0].bullets].reverse() }],
    skills: ['Design Systems', 'Accessibility', 'Figma'],
    cover_letter: {
      greeting: 'Dear Hiring Manager,',
      paragraphs: [
        'I am applying for the Senior Product Designer role at Contoso, after 7 years of designing B2B SaaS products.',
        'At Brightline Analytics I built a component library of 120+ components that 4 product teams use.',
        'I would be glad to talk about the role. Thank you for your time.',
      ],
      closing: 'Kind regards,',
    },
    matched_keywords: ['design systems'],
    missing_keywords: ['WCAG audits at scale'],
    notes: ['Led with the design system'],
  });
}

test.describe('tailor', () => {
  test('job text, an AI website, the pasted answer, the review: a tailored CV and a one-page letter', async ({ page, context }) => {
    test.setTimeout(90_000);
    // The AI websites are not opened for real.
    await context.route(/https:\/\/(chatgpt\.com|claude\.ai|gemini\.google\.com)\/.*/, r => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>AI</title>' }));
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await loadSamples(page);
    await page.locator('.nav a[href="#tailor"]').click();
    await expect(page.getByRole('heading', { name: /Tailor your CV/ })).toBeVisible();
    const cvId = await page.locator('[data-role="t-doc"]').inputValue();
    const generate = page.locator('[data-act="t-generate"]');
    await expect(generate).toBeDisabled(); // no job ad yet
    // As a guest the connected AIs say why they are off, and Quick tailor (no AI) is chosen.
    for (const id of ['claude', 'openai', 'gemini']) {
      await expect(page.locator(`[data-role="state-${id}"]`)).toHaveText(/Needs the Craftfolio server|Sign in to use it|Needs an API key/);
    }
    await expect(page.locator('input[name="t-ai"][value="quick"]')).toBeChecked();
    await page.locator('.t-ai[data-ai="web-chatgpt"]').click();

    await page.locator('[data-role="t-job"]').fill(JOB_AD);
    await expect(page.locator('[data-role="t-status"]')).toContainText('words');
    await page.locator('[data-role="t-cv-tpl"]').selectOption('signature-one');
    await page.locator('[data-role="t-letter-tpl"]').selectOption('classic');
    await expect(generate).toBeEnabled();
    const [site] = await Promise.all([context.waitForEvent('page'), generate.click()]);
    expect(site.url()).toBe('https://chatgpt.com/');
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(prompt).toContain('Contoso');
    expect(prompt).not.toContain('jordan.rivera@example.com');
    await expect(page.locator('[data-role="t-paste"]')).toBeVisible();

    await page.locator('[data-role="t-reply"]').fill(await sampleAnswer(page, cvId));
    await expect(page.locator('.t-review')).toBeVisible();
    await expect(page.locator('.t-change')).toHaveCount(4); // summary, first job, skills order, letter
    await expect(page.locator('[data-role="t-company"]')).toHaveValue('Contoso'); // read from the ad by the AI
    await page.locator('[data-act="t-save"]').click();
    await expect(page.locator('.t-made')).toHaveCount(2);
    const made = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const { pageCount } = await import('/js/fit.js');
      const cv = store.docs.find(d => d.type !== 'cover' && d.tags.includes('Tailored'));
      const letter = store.docs.find(d => d.type === 'cover' && d.tags.includes('Tailored'));
      return { cvTemplate: cv.templateId, cvTags: cv.tags, letterTemplate: letter.templateId, letterTitle: letter.title, letterPages: pageCount(letter) };
    });
    await expect(page.locator('.t-full-preview')).toHaveCount(2);
    await expect(page.locator('.t-full-preview').first()).toContainText('Preview CV');
    await expect(page.locator('.t-full-preview').last()).toContainText('Preview Cover letter');
    expect(await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const { pageCount } = await import('/js/fit.js');
      return pageCount(store.docs.find(d => d.type !== 'cover' && d.tags.includes('Tailored')));
    })).toBeLessThanOrEqual(2);
    expect(made).toEqual({ cvTemplate: 'signature-one', cvTags: ['Tailored', 'Contoso'], letterTemplate: 'classic', letterTitle: 'Cover Letter - Contoso', letterPages: 1 });
  });

  test('a link pasted as a guest explains how to go on', async ({ page }) => {
    await loadSamples(page);
    await page.goto('/#tailor');
    await page.locator('[data-role="t-job"]').fill('https://jobs.example.com/123');
    await expect(page.locator('[data-role="t-status"]')).toContainText('paste the job ad');
  });

  test('every document card has Tailor; a letter starts from its CV', async ({ page }) => {
    await loadSamples(page);
    const cvId = await page.evaluate(async () => (await import('/js/store.js')).store.docs.find(d => d.type !== 'cover').id);
    for (const card of await page.locator('.doc-card').all()) {
      await expect(card.locator(`a[href="#tailor-${cvId}"]`)).toBeVisible();
    }
  });
});

test.describe('quick tailor', () => {
  test('no AI: reorders by the job keywords at once, writes a template letter, makes both documents', async ({ page }) => {
    await loadSamples(page);
    await page.goto('/#tailor');
    await page.locator('[data-role="t-job"]').fill(JOB_AD);
    await page.locator('[data-role="t-company"]').fill('Contoso');
    await page.locator('[data-role="t-role"]').fill('Senior Product Designer');
    await page.locator('.t-ai[data-ai="quick"]').click();
    await expect(page.locator('[data-act="t-generate"]')).toHaveText(/now \(no AI\)/);
    await page.locator('[data-act="t-generate"]').click();
    await expect(page.locator('.t-review')).toBeVisible();
    const labels = await page.locator('.t-change .t-pick strong').allTextContents();
    expect(labels).toContain('Skills order');
    expect(labels).toContain('Cover letter');
    await expect(page.locator('.t-letter')).toContainText('Senior Product Designer position at Contoso');
    await expect(page.locator('.t-rejected')).toHaveCount(0);
    await page.locator('[data-act="t-save"]').click();
    await expect(page.locator('.t-made')).toHaveCount(2);
  });
});

test.describe('fit on pages', () => {
  test('Fit on 2 pages tightens a three-page CV to two; Undo restores the spacing', async ({ page }) => {
    await loadSamples(page);
    // Find a length that takes three pages at the default spacing and two at a tighter one.
    const id = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const { pageCount } = await import('/js/fit.js');
      await document.fonts.ready;
      const cv = store.docs.find(d => d.type !== 'cover');
      const line = i => `Delivered result number ${i} for a product team, working with design and engineering each week`;
      for (let n = 10; n < 120; n += 2) {
        cv.experience[0].bullets = Array.from({ length: n }, (_, i) => line(i + 1)).join('\n');
        const tight = { ...cv, theme: { ...cv.theme, spacing: 1, margin: 1 } };
        if (pageCount(cv) === 3 && pageCount(tight) === 2) break;
      }
      store.update(cv);
      return cv.id;
    });
    await page.goto(`/#edit-${id}`);
    await page.locator('[data-menu="layout"] > summary').click();
    const count = page.locator('[data-role="page-count"]');
    await expect(count).toHaveText('now 3 pages');
    await page.locator('[data-act="fit"][data-pages="2"]').click();
    await expect(page.locator('.toast')).toContainText('Now on 2 pages');
    await expect(count).toHaveText('now 2 pages');
    const theme = () => page.evaluate(async id => { const t = (await import('/js/store.js')).store.get(id).theme; return [t.spacing, t.margin]; }, id);
    const fitted = await theme();
    expect(fitted[0] < 3 || fitted[1] < 4).toBe(true);
    await page.locator('[data-menu="layout"] > summary').click();
    await page.locator('[data-act="undo"]').click();
    await expect.poll(theme).toEqual([3, 4]);
  });
});

test.describe('import a CV', () => {
  test('from a template card it opens in that template', async ({ page }) => {
    await page.goto('/#templates');
    await page.locator('input[data-act="import"][data-tpl="horizon"]').setInputFiles(cvFile());
    await expect(page.locator('.editor')).toBeVisible();
    const doc = await page.evaluate(async () => (await import('/js/store.js')).store.get(location.hash.replace('#edit-', '')));
    expect([doc.templateId, doc.personal.name]).toEqual(['horizon', 'Alex Morgan']);
  });

  test('into the open CV, keeping its design; Undo brings the content back', async ({ page }) => {
    await loadSamples(page);
    const id = await page.evaluate(async () => {
      const { store } = await import('/js/store.js');
      const cv = store.docs.find(d => d.type !== 'cover');
      Object.assign(cv, { templateId: 'signature', tags: ['Design'] });
      store.update(cv);
      return cv.id;
    });
    await page.goto(`/#edit-${id}`);
    await page.locator('input[data-role="import-into"]').setInputFiles(cvFile());
    await page.locator('.modal [data-ok]').click();
    const read = () => page.evaluate(async id => { const d = (await import('/js/store.js')).store.get(id); return [d.personal.name, d.templateId, d.tags.join()]; }, id);
    await expect.poll(read).toEqual(['Alex Morgan', 'signature', 'Design']);
    await page.locator('[data-act="undo"]').click();
    await expect.poll(read).toEqual(['Jordan Rivera', 'signature', 'Design']);
  });

  test('in Tailor, an imported CV becomes the one to tailor', async ({ page }) => {
    await loadSamples(page);
    await page.goto('/#tailor');
    await page.locator('input[data-act="t-import"]').setInputFiles(cvFile());
    await expect(page.locator('[data-role="t-doc"] option:checked')).toHaveText(/Alex Morgan/);
  });
});

test.describe('editing view matches the PDF', () => {
  test('in every template, the page being edited breaks into the same pages as the printed one', async ({ page }) => {
    const rows = await page.evaluate(async () => {
      const { renderDoc, TEMPLATES } = await import('/js/templates.js');
      const { paginate } = await import('/js/paginate.js');
      const { sampleResume } = await import('/js/data.js');
      await document.fonts.ready;
      // Long enough to run over a page; entries with empty optional fields, as imported CVs have.
      const base = sampleResume();
      base.experience = [...base.experience, ...base.experience, ...base.experience].map((e, i) => ({ ...e, id: `job${i}abc`, location: i % 2 ? '' : e.location }));
      base.education = [...base.education, { ...base.education[0], id: 'edu2abcd', location: '', details: '' }];
      const measure = (doc, editable) => {
        const host = document.body.appendChild(Object.assign(document.createElement('div'), { style: 'position:absolute;left:0;top:0;width:794px' }));
        host.innerHTML = renderDoc(doc, { editable });
        const p = host.querySelector('.page');
        const pages = paginate(p, 1123);
        const cols = [...p.querySelectorAll('.r-main, .r-side')].map(c => Math.round(c.getBoundingClientRect().height));
        host.remove();
        return { pages, cols };
      };
      return TEMPLATES.map(t => {
        const doc = { ...base, templateId: t.id };
        return { id: t.id, print: measure(doc, false), edit: measure(doc, true) };
      });
    });
    for (const r of rows) {
      expect(r.edit.pages, `${r.id}: pages`).toBe(r.print.pages);
      // Editable text boxes round a little differently; anything more than that is a layout difference.
      r.print.cols.forEach((h, i) => expect(Math.abs(r.edit.cols[i] - h), `${r.id}: column ${i + 1} ${r.edit.cols[i]} vs ${h}`).toBeLessThanOrEqual(3));
    }
  });
});


test('Signature keeps Languages on page two with comfortable skill gaps', async ({ page }) => {
  const rows = await page.evaluate(async () => {
    const { renderDoc } = await import('/js/templates.js');
    const { paginate } = await import('/js/paginate.js');
    const { sampleResume } = await import('/js/data.js');
    await document.fonts.ready;
    return [false, true].map(editable => {
      const doc = sampleResume();
      doc.templateId = 'signature';
      doc.skills = Array.from({ length: 24 }, (_, i) => `Technology ${i + 1}`).join(', ');
      const host = document.body.appendChild(document.createElement('div'));
      host.style.cssText = 'position:absolute;left:0;top:0;width:794px';
      host.innerHTML = renderDoc(doc, { editable });
      const p = host.querySelector('.page');
      const pages = paginate(p, 1123);
      const bottom = sec => p.querySelector(`[data-sec="${sec}"]`).getBoundingClientRect().bottom - p.getBoundingClientRect().top;
      const row = { pages, skills: bottom('skills'), certifications: bottom('certifications'),
        languages: p.querySelector('[data-sec="languages"]').getBoundingClientRect().top - p.getBoundingClientRect().top,
        gap: parseFloat(getComputedStyle(p.querySelector('.r-chips')).rowGap),
        count: p.querySelectorAll('.r-chips span').length, repeated: paginate(p, 1123) };
      host.remove();
      return row;
    });
  });
  for (const r of rows) {
    expect(r.skills).toBeLessThanOrEqual(1097);
    expect(r.certifications).toBeLessThanOrEqual(1097);
    expect(r.languages).toBeGreaterThanOrEqual(1144);
    expect(r.gap).toBeGreaterThanOrEqual(6.6);
    expect(r.count).toBe(24);
    expect(r.repeated).toBe(r.pages);
  }
  expect(rows[0].pages).toBe(rows[1].pages);
});


test('pasting mixed formatting into a bold achievement preserves normal text', async ({ page }) => {
  await loadSamples(page);
  const id = await page.evaluate(async () => {
    const { store } = await import('/js/store.js');
    const cv = store.docs.find(d => d.type !== 'cover');
    cv.experience[0].bullets = '**Old bold text**';
    store.update(cv);
    return cv.id;
  });
  await page.goto(`/#edit-${id}`);
  await page.locator('[data-edit-lines="experience.0.bullets"]').evaluate(el => {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('strong'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const data = new DataTransfer();
    data.setData('text/html', '<p><strong>Led delivery</strong> with normal text.</p><p>Second normal bullet.</p>');
    data.setData('text/plain', 'Led delivery with normal text.\nSecond normal bullet.');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const read = () => page.evaluate(async id => (await import('/js/store.js')).store.get(id).experience[0].bullets, id);
  await expect.poll(read).toBe('**Led delivery** with normal text.\nSecond normal bullet.');
  await page.locator('.title-input').click();
  await page.reload();
  await expect(page.locator('[data-edit-lines="experience.0.bullets"] strong')).toHaveText('Led delivery');
});


test('Tailor does not offer an over-limit CV as ready or save a partial pair', async ({ page }) => {
  await loadSamples(page);
  await page.evaluate(async () => {
    const { store } = await import('/js/store.js');
    const cv = store.docs.find(d => d.type !== 'cover');
    cv.education = Array.from({ length: 45 }, (_, i) => ({ ...cv.education[0], id: `education${i}`, details: 'Completed practical coursework and a substantial research project with an interdisciplinary engineering team.' }));
    store.update(cv);
  });
  await page.goto('/#tailor');
  await page.locator('[data-role="t-job"]').fill(JOB_AD);
  await page.locator('.t-ai[data-ai="quick"]').click();
  await page.locator('[data-act="t-generate"]').click();
  await expect(page.locator('.t-review')).toBeVisible();
  await page.locator('[data-act="t-save"]').click();
  await expect(page.locator('[data-fit-warning]')).toContainText('Nothing has been saved');
  await expect(page.locator('[data-download]')).toHaveCount(0);
  const count = await page.evaluate(async () => (await import('/js/store.js')).store.docs.length);
  expect(count).toBe(2);
});


test('clipboard bold markers are interpreted once, not doubled around role descriptions', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { clipboardLinesHtml, htmlToLines, editableToLines } = await import('/js/richtext.js');
    const read = html => editableToLines(new DOMParser().parseFromString(html, 'text/html').body);
    return {
      plain: read(clipboardLinesHtml('', 'Delivered normal text.\nUsed **Python** for automation.', true)),
      duplicate: htmlToLines('<p><strong>**Led delivery**</strong> with normal text.</p>'),
      normal: htmlToLines('<p>First normal description.</p><p>Second normal description.</p>'),
      visible: new DOMParser().parseFromString(clipboardLinesHtml('', 'Used **Python** for automation.', true), 'text/html').body.textContent,
    };
  });
  expect(result.plain).toBe('Delivered normal text.\nUsed **Python** for automation.');
  expect(result.duplicate).toBe('**Led delivery** with normal text.');
  expect(result.normal).toBe('First normal description.\nSecond normal description.');
  expect(result.visible).toBe('Used Python for automation.');
});


test('tailored CV and letter each open a read-only preview in another tab', async ({ page, context }) => {
  await loadSamples(page);
  await page.goto('/#tailor');
  await page.locator('[data-role="t-job"]').fill(JOB_AD);
  await page.locator('.t-ai[data-ai="quick"]').click();
  await page.locator('[data-act="t-generate"]').click();
  await page.locator('[data-act="t-save"]').click();
  const links = page.getByRole('link', { name: 'Open preview in new tab' });
  await expect(links).toHaveCount(2);
  for (let i = 0; i < 2; i++) {
    const [preview] = await Promise.all([context.waitForEvent('page'), links.nth(i).click()]);
    await expect(preview.locator('.document-preview .page')).toBeVisible();
    await expect(preview.locator('[contenteditable]')).toHaveCount(0);
    await expect(preview.getByRole('button', { name: 'Download PDF' })).toBeVisible();
    await expect(preview.locator('[data-preview-count]')).toContainText('page');
    expect(await preview.evaluate(() => window.opener === null)).toBe(true);
    await preview.reload();
    await expect(preview.locator('.document-preview .page')).toBeVisible();
    await preview.close();
  }
  await expect(page.locator('.t-done')).toBeVisible();
  expect(page.url()).toContain('#tailor');
});


test('cover letter keeps Tab indentation and pasted lists after reload', async ({ page }) => {
  const id = await page.evaluate(async () => {
    const { blankLetter } = await import('/js/data.js');
    const { store } = await import('/js/store.js');
    const doc = blankLetter('banner');
    doc.body = 'Opening paragraph.';
    store.add(doc);
    return doc.id;
  });
  await page.goto(`/#edit-${id}`);
  const body = page.locator('.l-edit');
  await body.evaluate(el => {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el.querySelector('p'));
    range.collapse(true);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
  });
  await page.keyboard.press('Tab');
  const read = () => page.evaluate(async id => (await import('/js/store.js')).store.get(id).body, id);
  await expect.poll(read).toContain('\tOpening');
  await body.evaluate(el => {
    el.focus();
    const range = document.createRange(); range.selectNodeContents(el);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    const data = new DataTransfer();
    data.setData('text/html', '<p>My experience:</p><ul><li>Built <strong>Python</strong> services.</li><li>Improved delivery.</li></ul><p>Thank you.</p><ol><li>First result.</li><li>Second result.</li></ol>');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(read).toContain('- Built **Python** services.');
  await page.locator('.title-input').click();
  await page.reload();
  await expect(body.locator('ul li')).toHaveCount(2);
  await expect(body.locator('ol li')).toHaveCount(2);
  await expect(body.locator('strong')).toHaveText('Python');
  // The form's Body textarea accepts tabs too, not focus navigation.
  const textarea = page.locator('[data-path="body"]');
  await textarea.focus();
  await textarea.evaluate(el => el.setSelectionRange(0, 0));
  await page.keyboard.press('Tab');
  await expect.poll(read).toMatch(/^\t/);
  await page.locator('.title-input').click();
  await page.reload();
  await expect.poll(read).toMatch(/^\t/);
});


test('Documents tag dropdown switches between tagged CV groups and all documents', async ({ page }) => {
  await page.evaluate(async () => {
    const { blankResume } = await import('/js/data.js');
    const { store } = await import('/js/store.js');
    for (const [title, tags] of [['Backend CV', ['.NET']], ['Frontend CV', ['Angular']], ['Full-stack CV', ['.NET', 'Angular']], ['Untagged CV', []]]) {
      const cv = blankResume('signature');
      cv.title = title; cv.tags = tags; store.add(cv);
    }
  });
  await page.goto('/#documents');
  const filter = page.getByLabel('Filter by tag', { exact: true });
  await expect(page.locator('.doc-card')).toHaveCount(4);
  await expect(filter.locator('option')).toHaveText(['All documents (4)', '.NET (2)', 'Angular (2)']);
  await filter.selectOption('.NET');
  await expect.poll(async () => (await page.locator('.doc-card h3').allTextContents()).sort()).toEqual(['Backend CV', 'Full-stack CV']);
  await expect(filter).toHaveValue('.NET');
  await filter.selectOption('Angular');
  await expect(page.locator('.doc-card')).toHaveCount(2);
  await expect(page.locator('.doc-grid')).toContainText('Frontend CV');
  await expect(page.locator('.doc-grid')).not.toContainText('Backend CV');
  await filter.selectOption('');
  await expect(page.locator('.doc-card')).toHaveCount(4);
});


test('Signature sidebar can be dragged, saved, undone and rendered without a divider', async ({ page }) => {
  await loadSamples(page);
  const id = await page.evaluate(async () => {
    const { store } = await import('/js/store.js');
    const cv = store.docs.find(d => d.type !== 'cover'); cv.templateId = 'signature'; store.update(cv); return cv.id;
  });
  await page.goto(`/#edit-${id}`);
  const handle = page.getByRole('slider', { name: 'Right column width' });
  await expect(handle).toBeVisible();
  const rect = await handle.boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 30);
  await page.mouse.down(); await page.mouse.move(rect.x - 40, rect.y + 30, { steps: 6 }); await page.mouse.up();
  const width = await handle.getAttribute('aria-valuenow');
  expect(Number(width)).toBeGreaterThan(175);
  await page.reload();
  await expect(handle).toHaveAttribute('aria-valuenow', width);
  await handle.focus(); await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', String(Number(width) - 5));
  await page.locator('[data-act="undo"]').click();
  await expect(handle).toHaveAttribute('aria-valuenow', width);
  const printed = await page.evaluate(async id => {
    const { renderDoc } = await import('/js/templates.js');
    const { store } = await import('/js/store.js');
    return renderDoc(store.get(id));
  }, id);
  expect(printed).toContain(`--side-width:${width}pt`);
  expect(printed).not.toContain('data-sidebar-resizer');
});


test('Atlas renders grouped skills, courses and volunteering and preserves them across templates', async ({ page }) => {
  const id = await page.evaluate(async () => {
    const { sampleResume } = await import('/js/data.js');
    const { store } = await import('/js/store.js');
    const cv = sampleResume('atlas');
    cv.skills = 'Cloud Platforms: AWS, Azure\nAutomation: Terraform, Python, Bash\nCompute: Linux, Windows Server, VMware\nNetworking: VPN, DNS, IAM\nMonitoring: Grafana, CloudWatch\nData Protection: Backup, Disaster Recovery';
    cv.conferences = [{ id: 'courseabc', role: 'Cloud Engineering Community Day', company: 'Engineering Network', location: 'Berlin', start: '2024', end: '', about: '', bullets: 'Presented practical automation patterns.' }];
    cv.volunteering = [{ id: 'volunteerabc', role: 'Career mentor', company: 'Community Network', location: '', start: '2022', end: 'Present', about: '', bullets: 'Mentored engineers entering cloud infrastructure roles.' }];
    store.add(cv); return cv.id;
  });
  await page.goto(`/#edit-${id}`);
  await expect(page.locator('.tpl-atlas .a-contact')).toBeVisible();
  await expect(page.locator('.a-skill')).toHaveCount(6);
  await expect(page.locator('[data-sec="conferences"]')).toContainText('Cloud Engineering Community Day');
  await expect(page.locator('[data-sec="volunteering"]')).toContainText('Career mentor');
  await page.locator('.title-input').click();
  const stats = await page.evaluate(async id => {
    const { normalizeDoc } = await import('/js/data.js');
    const { renderDoc } = await import('/js/templates.js');
    const { store } = await import('/js/store.js');
    const cv = normalizeDoc(store.get(id));
    return { courses: cv.conferences.length, volunteers: cv.volunteering.length, classic: renderDoc({ ...cv, templateId: 'classic' }) };
  }, id);
  expect(stats.courses).toBe(1); expect(stats.volunteers).toBe(1);
  expect(stats.classic).toContain('Career mentor');
  expect(stats.classic).toContain('Cloud Engineering Community Day');
  const pdf = await page.evaluate(async id => {
    const { buildPdf } = await import('/js/pdf-export.js');
    const { fileToText } = await import('/js/importer.js');
    const { store } = await import('/js/store.js');
    const out = await buildPdf(store.get(id), document.querySelector('#print-area'));
    const text = await fileToText(new File([out.blob], 'atlas.pdf', { type: 'application/pdf' }));
    return { mode: out.text, pages: out.pages, text };
  }, id);
  expect(pdf.mode).toBe('text');
  expect(pdf.pages).toBeLessThanOrEqual(2);
  expect(pdf.text).toContain('Career mentor');
  expect(pdf.text).toContain('Cloud Engineering Community Day');
});


test('Atlas applies the theme colour and saves font size without changing page width', async ({ page }) => {
  await loadSamples(page);
  const id = await page.evaluate(async () => {
    const { store } = await import('/js/store.js');
    const cv = store.docs.find(d => d.type !== 'cover'); cv.templateId = 'atlas'; store.update(cv); return cv.id;
  });
  await page.goto(`/#edit-${id}`);
  const text = page.locator('.a-summary');
  const initial = await text.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  await page.locator('[data-menu="themes"] > summary').click();
  await page.locator('[data-act="color"][data-color="#7c3aed"]').click();
  await expect(page.locator('.a-contact')).toHaveCSS('background-color', 'rgb(124, 58, 237)');
  await expect(page.locator('.tpl-atlas .r-name')).toHaveCSS('color', 'rgb(124, 58, 237)');
  await page.locator('[data-menu="fonts"] > summary').click();
  await page.getByRole('slider', { name: 'Font size', exact: true }).fill('120');
  const changed = await text.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(changed / initial).toBeCloseTo(1.2, 1);
  await expect(page.locator('.tpl-atlas')).toHaveCSS('width', '794px');
  await page.locator('.title-input').click(); await page.reload();
  await expect(page.locator('.a-contact')).toHaveCSS('background-color', 'rgb(124, 58, 237)');
  const setting = await page.evaluate(async id => (await import('/js/store.js')).store.get(id).theme.fontSize, id);
  expect(setting).toBe(120);
  expect(await text.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(changed, 1);
});
