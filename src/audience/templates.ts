// Ready-made decks to start from: a quiz, an icebreaker, visitor feedback, team trivia, a workshop check-in and an
// exhibition opening. Every question can be changed; the facts are plain school science.
import type { Deck, Slide, SlideType } from '../shared/model';
import { makeDeck, makeSlide } from '../shared/defs';
import { newId } from '../shared/model';

const sl = (type: SlideType, patch: Partial<Slide>): Slide => ({ ...makeSlide(type), id: newId('Q'), ...patch });
const choice = (title: string, options: string[], right: number, explanation = '', seconds = 20): Slide =>
  sl('choice', { title, options: options.map((text, i) => ({ text, correct: i === right })), seconds, points: 1000, explanation });

export interface DeckTemplate {
  id: string;
  name: string;
  blurb: string;
  make: () => Deck;
}

function deck(title: string, slides: Slide[], settings: Partial<Deck['settings']> = {}): Deck {
  const d = makeDeck(title);
  d.slides = slides;
  Object.assign(d.settings, settings);
  return d;
}

export const DECK_TEMPLATES: DeckTemplate[] = [
  {
    id: 'science-quiz', name: 'Science quiz', blurb: 'Ten quick questions of several kinds, a leaderboard after each, streak bonuses.',
    make: () => deck('Science quiz', [
      sl('content', { title: 'Science quiz', body: 'Scan the code to join. Fastest right answers score most!', layout: 'title' }),
      choice('Which planet is the largest?', ['Earth', 'Jupiter', 'Mars', 'Venus'], 1, 'Jupiter is more than eleven times as wide as Earth.'),
      choice('What do bees make from nectar?', ['Wax', 'Honey', 'Silk', 'Pollen'], 1),
      sl('multi', { title: 'Which of these are mammals?', options: [{ text: 'Bat', correct: true }, { text: 'Shark' }, { text: 'Whale', correct: true }, { text: 'Penguin' }], seconds: 30, points: 1000, explanation: 'Bats and whales feed their young on milk.' }),
      sl('type', { title: 'What gas do plants take in to make food?', accepted: ['carbon dioxide', 'co2'], seconds: 30, points: 1000 }),
      sl('number', { title: 'How many legs does a spider have?', answer: 8, tolerance: 0, seconds: 20, points: 1000 }),
      choice('Which is the hardest natural material?', ['Gold', 'Granite', 'Diamond', 'Iron'], 2),
      sl('order', { title: 'Put these in order, smallest first', options: [{ text: 'Atom' }, { text: 'Cell' }, { text: 'Ant' }, { text: 'Elephant' }], seconds: 40, points: 1000 }),
      choice('Sound travels fastest through…', ['Air', 'Water', 'Steel', 'A vacuum'], 2, 'Sound needs something to travel through; it is fastest in stiff solids.'),
      sl('categorise', { title: 'Conductor or insulator?', groups: [{ name: 'Conducts electricity', items: ['Copper', 'Graphite'] }, { name: 'Insulator', items: ['Rubber', 'Glass'] }], seconds: 40, points: 1000 }),
      choice('What makes the sky look blue?', ['Reflection of the sea', 'Scattering of sunlight by air', 'Blue gases', 'Ozone'], 1),
      sl('content', { title: 'Thank you for playing!', body: 'Ask us about anything you saw today.', layout: 'statement' }),
    ], { leaderboard: 'each', streak: true, partial: true }),
  },
  {
    id: 'icebreaker', name: 'Icebreaker', blurb: 'A word cloud, a poll, a scale and a wheel to pick someone — warm a room up.',
    make: () => deck('Icebreaker', [
      sl('content', { title: 'Hello!', body: 'Join with your phone: no app needed.', layout: 'title' }),
      sl('wordcloud', { title: 'One word for how you feel today', limit: 2, live: true }),
      sl('poll', { title: 'Which would you rather explore?', options: [{ text: 'The deep ocean' }, { text: 'Outer space' }, { text: 'Inside a volcano' }, { text: 'A rainforest canopy' }], live: true, chart: 'donut' }),
      sl('scale', { title: 'How much do you agree?', statements: ['I like trying things with my hands', 'I ask lots of questions'], max: 5, labels: ['Not at all', 'Very much'], live: true }),
      sl('spinner', { title: 'Who tells us their favourite invention?', entries: [], removeWinner: true }),
    ], { leaderboard: 'never', anonymous: false }),
  },
  {
    id: 'feedback', name: 'Visitor feedback', blurb: 'Anonymous, self-paced questions for a kiosk or the end of a show.',
    make: () => deck('Tell us what you think', [
      sl('content', { title: 'Tell us what you think', body: 'Three minutes, no names. Thank you!', layout: 'title' }),
      sl('scale', { title: 'The gallery was…', statements: ['Interesting', 'Easy to understand', 'Good for my age'], max: 5, labels: ['Not at all', 'Very'], live: true }),
      sl('poll', { title: 'What did you like best?', options: [{ text: 'Hands-on exhibits' }, { text: 'The show' }, { text: 'The films' }, { text: 'The guides' }], live: true, chart: 'bars' }),
      sl('ideas', { title: 'What should we add next?', limit: 2, voting: false, live: true }),
      sl('wordcloud', { title: 'Your visit in one word', limit: 1, live: true }),
    ], { anonymous: true, selfPaced: true, leaderboard: 'never', reactions: false }),
  },
  {
    id: 'team-trivia', name: 'Team trivia', blurb: 'Three teams, partly-right answers score, streaks earn bonuses, team leaderboard.',
    make: () => deck('Team trivia', [
      sl('content', { title: 'Team trivia', body: 'Pick a team when you join.', layout: 'title' }),
      choice('Which organ pumps blood?', ['Lungs', 'Heart', 'Liver', 'Kidneys'], 1),
      sl('match', { title: 'Match the tool to what it measures', pairs: [['Thermometer', 'Temperature'], ['Barometer', 'Air pressure'], ['Anemometer', 'Wind speed']], seconds: 45, points: 1000 }),
      sl('multi', { title: 'Which of these are renewable energy?', options: [{ text: 'Solar', correct: true }, { text: 'Coal' }, { text: 'Wind', correct: true }, { text: 'Hydro', correct: true }], seconds: 30, points: 1000 }),
      choice('What is H₂O?', ['Salt', 'Water', 'Hydrogen gas', 'Oxygen gas'], 1),
      sl('order', { title: 'Order the stages of a butterfly', options: [{ text: 'Egg' }, { text: 'Caterpillar' }, { text: 'Chrysalis' }, { text: 'Butterfly' }], seconds: 40, points: 1000 }),
    ], { teams: ['Red', 'Blue', 'Green'], leaderboard: 'each', partial: true, streak: true }),
  },
  {
    id: 'workshop', name: 'Workshop check-in', blurb: 'A join form (school, class), what people know already, a few key ideas and a quick check.',
    make: () => deck('Workshop: simple machines', [
      sl('content', { title: 'Simple machines', body: 'Today: levers, pulleys and wheels.', layout: 'title' }),
      sl('poll', { title: 'Have you used a pulley before?', options: [{ text: 'Yes' }, { text: 'Not sure' }, { text: 'No' }], live: true, chart: 'pie' }),
      sl('content', { title: 'Three ideas to remember', body: 'A lever turns about a pivot\nA pulley changes the direction of a pull\nLess force can mean more distance', layout: 'bullets' }),
      sl('content', { title: '3×', body: 'the force a lever can give when your end is three times as far from the pivot', layout: 'number' }),
      choice('A see-saw is a kind of…', ['Pulley', 'Lever', 'Screw', 'Wedge'], 1),
      sl('ideas', { title: 'Where have you seen a simple machine at home?', limit: 2, voting: true, live: true }),
    ], { joinForm: [{ id: 'school', label: 'School', kind: 'text', required: true }, { id: 'class', label: 'Class', kind: 'choice', options: ['5', '6', '7', '8', '9', '10'] }] }),
  },
  {
    id: 'opening', name: 'Exhibition opening', blurb: 'Welcome slides, a quote, a big number, a word cloud and questions for the speakers.',
    make: () => deck('Welcome to the new gallery', [
      sl('content', { title: 'Welcome to the new gallery', body: 'Join on your phone to take part.', layout: 'title' }),
      sl('content', { title: 'The best exhibits answer one question and start three more.', body: 'the design team', layout: 'quote' }),
      sl('content', { title: '120', body: 'hands-on exhibits, made in our own workshop', layout: 'number' }),
      sl('content', { title: 'What is inside', body: 'Light and sound\nMotion and machines\n---\nLiving world\nSpace', layout: 'columns' }),
      sl('wordcloud', { title: 'What are you most curious about?', limit: 3, live: true }),
      sl('qa', { title: 'Questions for the team' }),
    ], { leaderboard: 'never', qa: true }),
  },
];
