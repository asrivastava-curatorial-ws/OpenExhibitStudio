// Shared by the phone page, the presenter console, the board and Studio's slide preview.

import type { Slide } from '../shared/model';

export const AVATARS = ['🦁', '🐯', '🐼', '🦊', '🐨', '🐸', '🐙', '🦉', '🐝', '🦋', '🐢', '🐬', '🦜', '🐘', '🦒', '🐧', '🦀', '🐳', '🐞', '🦚'];
export const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉', '🤔', '🔥'];

export const SLIDE_TYPES: { type: Slide['type']; label: string; icon: string; group: 'Quiz' | 'Opinion' | 'Present'; help: string }[] = [
  { type: 'choice', label: 'Pick answer', icon: '◉', group: 'Quiz', help: 'One right answer; faster answers score more.' },
  { type: 'multi', label: 'Pick answers', icon: '☑', group: 'Quiz', help: 'Several right answers: all must be chosen.' },
  { type: 'image-choice', label: 'Pick a picture', icon: '▦', group: 'Quiz', help: 'Answers are pictures.' },
  { type: 'type', label: 'Type answer', icon: '⌨', group: 'Quiz', help: 'Typed answers; small typos are accepted.' },
  { type: 'number', label: 'Number', icon: '#', group: 'Quiz', help: 'A number, with an optional tolerance.' },
  { type: 'order', label: 'Correct order', icon: '⇅', group: 'Quiz', help: 'Put items in order (shuffled on phones).' },
  { type: 'match', label: 'Match pairs', icon: '⇄', group: 'Quiz', help: 'Match each item to its partner.' },
  { type: 'categorise', label: 'Categorise', icon: '⊞', group: 'Quiz', help: 'Sort items into groups.' },
  { type: 'pin', label: 'Pin on image', icon: '📍', group: 'Quiz', help: 'Tap the right spot on a picture.' },
  { type: 'poll', label: 'Poll', icon: '▮', group: 'Opinion', help: 'Vote for an option; results live.' },
  { type: 'wordcloud', label: 'Word cloud', icon: '☁', group: 'Opinion', help: 'Short words; repeated words grow.' },
  { type: 'scale', label: 'Scales', icon: '⋯', group: 'Opinion', help: 'Rate statements from 1 to N.' },
  { type: 'ranking', label: 'Ranking', icon: '≡', group: 'Opinion', help: 'Rank options; combined by points.' },
  { type: 'ideas', label: 'Brainstorm', icon: '💡', group: 'Opinion', help: 'Share ideas, then vote for the best.' },
  { type: 'qa', label: 'Q&A', icon: '?', group: 'Opinion', help: 'Audience questions with upvotes and moderation.' },
  { type: 'spinner', label: 'Spinner wheel', icon: '◎', group: 'Present', help: 'Pick a random winner or entry.' },
  { type: 'content', label: 'Content', icon: '▭', group: 'Present', help: 'Title, text and picture.' },
];
export const SLIDE_TYPE = Object.fromEntries(SLIDE_TYPES.map((t) => [t.type, t]));

const SCORED = ['choice', 'multi', 'image-choice', 'type', 'number', 'order', 'match', 'categorise', 'pin'];
export function scored(s: Pick<Slide, 'type'>): boolean {
  return SCORED.includes(s.type);
}

/** A slide as phones and boards get it (mirrors Room::public_slide), with images from `url`. */
export function publicSlide(s: Slide, url: (id: string) => string): any {
  const v: any = { id: s.id, type: s.type, title: s.title, body: s.body, seconds: s.seconds, points: s.points, max: s.max, labels: s.labels, statements: s.statements, limit: s.limit, voting: s.voting, layout: s.layout, live: s.live, chart: s.chart };
  if (s.image) v.image = url(s.image);
  if (s.video) v.video = url(s.video);
  if (s.design) v.design = { ...s.design, ...(s.design.image ? { image: url(s.design.image) } : {}) };
  v.options = (s.options ?? []).map((o) => ({ text: o.text, ...(o.image ? { image: url(o.image) } : {}) }));
  if (s.type === 'match') {
    v.left = (s.pairs ?? []).map((p) => p[0]);
    v.right = (s.pairs ?? []).map((p) => p[1]);
  }
  if (s.type === 'categorise') {
    v.groups = (s.groups ?? []).map((g) => g.name);
    v.items = (s.groups ?? []).flatMap((g) => g.items);
  }
  if (s.type === 'spinner') {
    v.entries = (s.entries ?? []).filter((e) => e.trim());
    v.winners = [];
  }
  return v;
}

/** A board state for previewing one slide while authoring. */
export function previewState(deck: { title: string; slides: Slide[]; settings: any }, index: number, url: (id: string) => string, phase = 'open'): any {
  const slide = deck.slides[index];
  // Made-up answers so the Results and Leaderboard previews show what they will look like.
  const people = [['🦊', 'Asha', 2850, 950], ['🐼', 'Ravi', 2310, 0], ['🦉', 'Meera', 1980, 870], ['🐯', 'Kabir', 1240, 610], ['🐬', 'Isha', 860, 0]]
    .map(([avatar, name, score, gain], i) => ({ rank: i + 1, avatar, name, score, gain }));
  const options = slide?.options ?? [];
  const results = phase === 'reveal' && slide
    ? {
      answered: 18, participants: 20, counts: options.map((_, i) => [7, 4, 3, 2, 1, 1, 0, 0][i] ?? 0),
      correct: ['choice', 'multi', 'image-choice'].includes(slide.type) ? options.map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0)
        : slide.type === 'number' ? { answer: slide.answer ?? 0, tolerance: slide.tolerance ?? 0 } : slide.type === 'type' ? (slide.accepted?.[0] ?? '') : undefined,
      words: [['curious', 6], ['wonder', 4], ['light', 3], ['stars', 3], ['energy', 2]], average: slide.answer, values: [1, 3, 6, 4, 2],
    }
    : { answered: 0, participants: 0 };
  return {
    active: true, code: '123456', join: 'http://192.168.1.10:8790/j/123456', title: deck.title, theme: deck.settings.theme, phase,
    index, total: deck.slides.length, count: phase === 'lobby' ? 5 : 20, teams: deck.settings.teams, locked: false, selfPaced: deck.settings.selfPaced,
    slide: slide ? publicSlide(slide, url) : null, deadline: 0, paused: null, opened: 0, results,
    leaderboard: phase === 'leaderboard' ? { people, teams: [] } : null, qa: [], spin: null, reactions: [], people: phase === 'lobby' ? people.map((p) => ({ avatar: p.avatar, name: p.name })) : [],
  };
}
