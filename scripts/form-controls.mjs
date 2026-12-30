// How a person uses the app's own lists and calendars, for the browser checks.

/** Chooses `option` in the list labelled `label`. */
export async function choose(page, form, label, option) {
  await form.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** Picks a YYYY-MM-DD day for the date field that sends its value as `name`. */
export async function pickDay(page, form, name, day) {
  await form.locator(`[data-date-field="${name}"]`).click();
  const calendar = page.locator('[data-slot="calendar"]');
  const month = () => calendar.locator('td:not([data-outside])[data-day]').first().getAttribute('data-day');
  for (let steps = 0; steps < 600; steps++) {
    const shown = (await month()).slice(0, 7);
    if (shown === day.slice(0, 7)) break;
    await calendar.getByRole('button', { name: shown > day ? 'Go to the Previous Month' : 'Go to the Next Month' }).click();
  }
  await calendar.locator(`td:not([data-outside])[data-day="${day}"] button`).click();
}
