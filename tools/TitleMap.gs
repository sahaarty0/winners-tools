/**
 * Company X-Ray: nearest benchmark title.
 * The page sends the title the user typed plus the list of titles and levels that are in the benchmark file.
 * This function asks Gemini for the nearest title or level and returns the match, the level and one line of reason.
 * It reads no file and knows no title: everything it may answer with is in the list it was given.
 * Not part of the live deployment until the Proxy.gs function list also names it.
 */
function mapBenchmarkTitle(args) {
  args = args || {};
  const title = String(args.title || '').trim().slice(0, 120);
  const candidates = String(args.candidates || '').slice(0, 6000);
  const levels = String(args.levels || '').slice(0, 800);
  if (!title || !candidates) return { success: false, error: { code: 'BAD_INPUT', message: 'title and candidates are required' } };

  const schema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      title: { type: 'string', description: 'A title copied exactly from the list, or an empty string when none is close.' },
      level: { type: 'string', description: 'The level code of the match, for example the code that sits after the bar in the list line.' },
      reason: { type: 'string', description: 'One short line in Egyptian Arabic saying why this is the nearest match.' }
    },
    required: ['title', 'level', 'reason']
  };
  const input =
    'Job title typed by the user: "' + title + '"\n\n' +
    'Levels: ' + levels + '\n\n' +
    'Titles in the file, one per line as "title | level":\n' + candidates + '\n\n' +
    'Pick the title in the list that is nearest in duties and seniority to the typed title. ' +
    'Copy it exactly. If none is close, leave title empty and give the level the typed title belongs to. ' +
    'Answer with the structured fields only. The reason is one line.';
  try {
    const out = geminiStructuredAnalysis_({ input: input, schema: schema, maxOutputTokens: 400 });
    const d = out && out.data || {};
    return { success: true, result: { title: String(d.title || ''), level: String(d.level || ''), reason: String(d.reason || '').split('\n')[0].slice(0, 220) } };
  } catch (e) {
    return { success: false, error: { code: 'MAP_FAILED', message: String(e && e.message || e).slice(0, 160) } };
  }
}
