// Builds the examples bundled with the app (public/examples/<name>/ + index.json):
// the OpenExhibit 0.3 examples converted to this format, plus new ones.
//
//   npx rolldown scripts/make-examples.ts -p node -f esm -o /tmp/make-examples.mjs
//   node /tmp/make-examples.mjs <0.3 examples folder> public/examples

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { import03 } from '../src/shared/import03';
import { makeDeck, makeExhibit, makeLayer, makeScene, makeSlide, makeRule } from '../src/shared/defs';
import { applyTemplate } from '../src/shared/templates';
import type { Exhibit, Layer, SlideType } from '../src/shared/model';

const [, , from = '', out = 'public/examples'] = process.argv;
if (!from || !existsSync(from)) {
  console.error('usage: node make-examples.mjs <0.3 examples folder> [out]');
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const index: { name: string; title: string; summary: string }[] = [];

const SUMMARY: Record<string, string> = {
  '01-solar': 'A touch kiosk: planets orbit at their real periods; buttons pick a planet.',
  '02-panorama': 'Three blended projectors show one wide timeline.',
  '03-earth': 'A globe lit by four projectors; the map turns with a dial.',
  '04-cyclorama': 'A curved screen with the same story in three languages.',
  '05-room': 'Walls and floor of an immersive room, one scene per surface.',
  '06-digital-book': 'A touchscreen book with page turns.',
  '07-physical-book': 'A printed book whose pages bring up projected media.',
  '08-arduino': 'An Arduino dial and lamp wired to the exhibit (OES1 firmware).',
  '09-esp32': 'An ESP32 over Wi-Fi: buttons move a servo, a sensor drives the picture.',
  '10-floor': 'Particles on a table or floor that follow visitors.',
  '11-mixed': 'A kiosk and a projection on two computers sharing one visit.',
  '12-postcards': 'Visitors draw postcards on a tablet; they float onto a projected wall.',
  '13-shows': 'Short films in a loop with a “next film” button.',
  '14-live-quiz': 'A team quiz on visitors’ phones with leaderboards.',
  '15-live-show': 'A live talk with polls, word cloud, scales, ideas, Q&A and a prize spinner.',
  '16-green-screen': 'A green-screen photo booth with video backgrounds and QR downloads.',
};

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function write(name: string, doc: Exhibit, assetsFrom?: string) {
  const dir = join(out, name);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  if (assetsFrom && existsSync(assetsFrom)) cpSync(assetsFrom, join(dir, 'assets'), { recursive: true });
  // Sizes and digests from the copied files; the conversion note is not needed any more.
  for (const a of Object.values(doc.assets)) {
    delete (a as any).source;
    const p = join(dir, a.path);
    if (existsSync(p)) {
      a.size = readFileSync(p).length;
      a.sha256 = sha256(p);
    }
  }
  writeFileSync(join(dir, 'exhibit.json'), JSON.stringify(doc, null, 1));
  index.push({ name, title: doc.title, summary: SUMMARY[name] ?? '' });
}

// ---------------------------------------------------------------- 0.3 examples, converted

for (const name of readdirSync(from).sort()) {
  const file = join(from, name, 'project.oes.json');
  if (!existsSync(file)) continue;
  const { doc, notes } = import03(JSON.parse(readFileSync(file, 'utf8')));
  doc.id = `X-${name}`;
  write(name, doc, join(from, name, 'assets'));
  console.log(`${name}: ${doc.title}${notes.length ? ` (${notes.length} notes)` : ''}`);
}

// ---------------------------------------------------------------- new examples

/** A welcome kiosk in English, Hindi and Kannada with two topics, a back button and idle reset. */
function welcomeKiosk(): Exhibit {
  const ex = applyTemplate(makeExhibit('Welcome kiosk (3 languages)'), 'Kiosk');
  ex.languages = ['en', 'hi', 'kn'];
  ex.settings.idleSeconds = 90;
  const W = ex.screens[0].width, H = ex.screens[0].height;
  const home = ex.scenes.find((s) => s.id === ex.screens[0].start)!;
  home.name = 'Welcome';
  home.background = '#0d1117';
  const text = (t: Record<string, string>, x: number, y: number, w: number, h: number, size: number, color = '#e6edf3', align = 'center'): Layer => {
    const l = makeLayer('text', x, y);
    Object.assign(l, { w, h, name: t.en.slice(0, 24) });
    Object.assign(l.props, { text: t, size, color, align, valign: 'middle' });
    return l;
  };
  const button = (label: Record<string, string>, x: number, y: number, actions: any[], bg = '#238636'): Layer => {
    const l = makeLayer('button', x, y);
    Object.assign(l, { w: 520, h: 120, name: label.en });
    Object.assign(l.props, { label, size: 40, background: bg });
    l.actions = actions;
    return l;
  };
  const topics = [
    { name: 'Engines', title: { en: 'How engines work', hi: 'इंजन कैसे काम करते हैं', kn: 'ಎಂಜಿನ್‌ಗಳು ಹೇಗೆ ಕೆಲಸ ಮಾಡುತ್ತವೆ' }, body: { en: 'Fuel burns, gas expands and pushes a piston. The crank turns that push into rotation.', hi: 'ईंधन जलता है, गैस फैलती है और पिस्टन को धकेलती है। क्रैंक उस धक्के को घुमाव में बदलता है।', kn: 'ಇಂಧನ ಉರಿಯುತ್ತದೆ, ಅನಿಲ ವಿಸ್ತರಿಸಿ ಪಿಸ್ಟನ್ ಅನ್ನು ತಳ್ಳುತ್ತದೆ. ಕ್ರ್ಯಾಂಕ್ ಆ ತಳ್ಳುವಿಕೆಯನ್ನು ತಿರುಗುವಿಕೆಯಾಗಿ ಬದಲಾಯಿಸುತ್ತದೆ.' } },
    { name: 'Electricity', title: { en: 'Electricity at home', hi: 'घर में बिजली', kn: 'ಮನೆಯಲ್ಲಿ ವಿದ್ಯುತ್' }, body: { en: 'Power stations push charges through wires. Switches close the circuit so current can flow.', hi: 'बिजलीघर तारों के ज़रिये आवेश भेजते हैं। स्विच परिपथ पूरा करता है ताकि धारा बह सके।', kn: 'ವಿದ್ಯುತ್ ಕೇಂದ್ರಗಳು ತಂತಿಗಳ ಮೂಲಕ ಆವೇಶವನ್ನು ಕಳುಹಿಸುತ್ತವೆ. ಸ್ವಿಚ್ ವಿದ್ಯುನ್ಮಂಡಲವನ್ನು ಮುಚ್ಚುತ್ತದೆ.' } },
  ];
  home.layers = [
    text({ en: 'Welcome to the museum', hi: 'संग्रहालय में आपका स्वागत है', kn: 'ವಸ್ತುಸಂಗ್ರಹಾಲಯಕ್ಕೆ ಸ್ವಾಗತ' }, 160, 120, W - 320, 160, 84),
    text({ en: 'Choose a topic', hi: 'एक विषय चुनें', kn: 'ಒಂದು ವಿಷಯವನ್ನು ಆರಿಸಿ' }, 160, 300, W - 320, 80, 40, '#8b949e'),
  ];
  topics.forEach((tp, i) => {
    const sc = makeScene(tp.name, W, H, '#0d1117');
    sc.transition = { type: 'slide-left', duration: 0.45 };
    sc.layers = [
      text(tp.title, 160, 120, W - 320, 140, 72),
      text(tp.body, 260, 320, W - 520, 360, 40, '#c9d1d9', 'left'),
      button({ en: '‹ Back', hi: '‹ वापस', kn: '‹ ಹಿಂದೆ' }, 160, H - 220, [{ type: 'back' }], '#30363d'),
    ];
    ex.scenes.push(sc);
    home.layers.push(button(tp.title, W / 2 - 540 + i * 560, 480, [{ type: 'goto', scene: sc.id }, { type: 'add', var: 'visits', value: { value: 1 } }]));
  });
  ['English', 'हिन्दी', 'ಕನ್ನಡ'].forEach((label, i) => {
    const b = makeLayer('button', W / 2 - 480 + i * 330, H - 200);
    Object.assign(b, { w: 300, h: 96, name: label });
    Object.assign(b.props, { label, size: 34, background: '#1f6feb' });
    b.actions = [{ type: 'language', lang: ex.languages[i] }];
    home.layers.push(b);
  });
  const count = makeLayer('text', W - 560, 40);
  Object.assign(count, { w: 520, h: 60, name: 'Visits' });
  Object.assign(count.props, { text: { en: 'Topics opened today: {visits}', hi: 'आज खोले गए विषय: {visits}', kn: 'ಇಂದು ತೆರೆದ ವಿಷಯಗಳು: {visits}' }, size: 26, color: '#8b949e', align: 'right' });
  home.layers.push(count);
  ex.variables.push({ name: 'visits', value: 0, keep: true });
  const r = makeRule();
  r.name = 'Back to English for each visitor';
  r.when = { type: 'visit' };
  r.do = [{ type: 'language', lang: 'en' }];
  ex.rules.push(r);
  return ex;
}

/** One slide of every type, with a board scene for the exhibit screen. */
function everySlide(): Exhibit {
  const ex = applyTemplate(makeExhibit('Live audience: every slide type'), 'Kiosk');
  const deck = makeDeck('Every slide type');
  const types: SlideType[] = ['content', 'choice', 'multi', 'image-choice', 'type', 'number', 'order', 'match', 'categorise', 'poll', 'wordcloud', 'scale', 'ranking', 'ideas', 'qa', 'spinner'];
  deck.slides = types.filter((t) => t !== 'image-choice').map((t) => makeSlide(t));
  deck.settings.teams = ['Raman', 'Bose', 'Saha'];
  ex.audience.decks.push(deck);
  const sc = ex.scenes.find((s) => s.id === ex.screens[0].start)!;
  sc.name = 'Board';
  const board = makeLayer('audience', 0, 0);
  Object.assign(board, { w: ex.screens[0].width, h: ex.screens[0].height });
  sc.layers = [board];
  return ex;
}

write('20-welcome-kiosk', welcomeKiosk());
SUMMARY['20-welcome-kiosk'] = 'A touch kiosk in English, Hindi and Kannada with topics, back button, visit counter and idle reset.';
index[index.length - 1].summary = SUMMARY['20-welcome-kiosk'];
write('21-every-slide', everySlide());
index[index.length - 1].summary = 'A deck with every live-audience slide type and a board on the exhibit screen.';

writeFileSync(join(out, 'index.json'), JSON.stringify(index, null, 1));
console.log(`${index.length} examples in ${out}`);
