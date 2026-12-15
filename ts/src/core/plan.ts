// What `squad plan --check` finds (ticket 048e), pure, as bash's plan_rows and plan_check: every claim of the plan's
// Feasibility table has an official source, a proof file and the result proven; every critique item has an answer.
// Texts are bytes as latin1 strings.
const records = (text: string): string[] => { const r = text.split('\n'); if (r[r.length - 1] === '') r.pop(); return r; };
const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const CROSS = String.fromCharCode(...new TextEncoder().encode('✖'));
export const crossMark = CROSS;

// plan_rows: [id, claim, source, proof, result] per row of the Feasibility table
export function planRows(plan: string): string[][] {
  const out: string[][] = [];
  let on = false;
  for (const l of records(plan)) {
    if (l.startsWith('## Feasibility')) { on = true; continue; }
    if (l.startsWith('## ')) on = false;
    if (!on || !l.startsWith('|')) continue;
    const c = l.replaceAll('\\|', '\x01').split('|');
    const n = c.length;
    let sep = true;
    for (let k = 1; k < n - 1; k++) { c[k] = c[k]!.replace(/^[ \t]+|[ \t]+$/g, '').replaceAll('\x01', '|'); if (!/^:?-+:?$/.test(c[k]!)) sep = false; }
    if (sep || c[1] === '#') continue;
    if ((c[1] ?? '') === '') c[1] = '(a row without an id)';
    out.push([1, 2, 3, 4, 5].map((k) => c[k] ?? ''));
  }
  return out;
}

export interface PlanFiles {
  readonly plan: string | undefined;
  readonly planPath: string;
  readonly critique: string | undefined;
  readonly proof: (name: string) => boolean; // .team/plan/proofs/<name> is a file and not empty
}

// plan_check: the problems, one a line; [] when the plan is complete
export function planCheck(f: PlanFiles): string[] {
  if (f.plan === undefined) return [`no plan: ${f.planPath}`];
  const out: string[] = [];
  let on = false, term = false; // a terminal platform: its mockups are captures of a real program, never HTML
  for (const l of records(f.plan)) {
    if (l.startsWith('## Platform and versions')) { on = true; continue; }
    if (l.startsWith('## ')) on = false;
    if (on && /(^|[^A-Za-z0-9_])(terminal|tui|herdr|tmux|cli)([^A-Za-z0-9_]|$)/i.test(l)) term = true;
  }
  let rows = 0;
  const tsv = planRows(f.plan).map((r) => r.join('\t'));
  for (const line of tsv.length ? tsv : ['']) {
    // read -r id _ src proof res with IFS=tab: tabs are blanks to read, so empty cells close up
    const w = line.replace(/^\t+|\t+$/g, '').split(/\t+/);
    const id = w[0] ?? '', src = w[2] ?? '', res = w.slice(4).join('\t');
    let proof = w[3] ?? '';
    if (id === '') continue;
    rows++;
    if (!/http:\/\/|https:\/\//.test(src)) out.push(`${id}: no official source URL`);
    proof = proof.replaceAll('`', '');
    if (proof === '' || proof === '-') out.push(`${id}: no proof file`);
    else {
      if (proof.startsWith('/') || proof.includes('..')) out.push(`${id}: the proof must be a file in .team/plan/proofs/ (no absolute path, no ..): ${proof}`);
      else if (!f.proof(proof)) out.push(`${id}: proof file missing or empty: ${proof}`);
      if (term && /\.(html|htm|HTML|HTM)$/.test(proof)) out.push(`${id}: a mockup for a terminal must be a capture of a real program, not an HTML page`);
    }
    const lres = lower(res);
    if (!(lres === 'proven' || lres.startsWith('proven ') || lres.startsWith('proven:'))) out.push(`${id}: not proven (${res || 'no result'})`);
    if (id === '(a row without an id)') out.push('a feasibility row has no id: every claim needs one (F-<n>)');
  }
  if (rows === 0) out.push('the feasibility table has no claim');
  if (f.critique === undefined) { out.push('no critique yet: run squad plan --critique'); return out; }
  const cr = records(f.critique);
  const ci = cr.filter((l) => /^ITEMS: *[0-9]+ *$/.test(l)).at(-1)?.match(/[0-9]+/)?.[0] ?? '';
  const cn = cr.filter((l) => /^[ \t\n\v\f\r]*- \[[ x]\]/.test(l)).length;
  if (ci === '') out.push("the critique has no 'ITEMS: <n>' line: it is not complete");
  else if (ci !== String(cn)) out.push(`the critique says ITEMS: ${ci} but has ${cn} item lines`);
  cr.forEach((l, i) => { if (/^[ \t\n\v\f\r]*- \[x\]/.test(l) && !l.includes('no item: GPT verified') && !/answer: *[^ ]/i.test(`${i + 1}:${l}`)) out.push(`critique line ${i + 1} is marked done but has no "Answer:"`); });
  cr.forEach((l, i) => { if (/^[ \t\n\v\f\r]*- \[ \]/.test(l)) out.push(`critique line ${i + 1} has no answer: ${l.replace(/^[ \t\n\v\f\r]*- \[ \] */, '')}`.slice(0, 160)); });
  return out;
}

// subst: each {{KEY}} of the template replaced, in the order given; every line ends with a newline (awk's print)
export function subst(template: string, keys: readonly [string, string][]): string {
  return records(template).map((l) => `${keys.reduce((s, [from, to]) => s.split(from).join(to), l)}\n`).join('');
}
