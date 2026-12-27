export const matches = [
  { id: 'coastal-vs-metro', home: 'Coastal Strikers', away: 'Metro Titans', shortHome: 'CST', shortAway: 'MTT', venue: 'Harbour Oval', format: 'T20', score: '124/3', overs: '14.2', rate: '8.65', image: '/images/mcg-night.webp', status: 'live' },
  { id: 'desert-vs-harbour', home: 'Desert Falcons', away: 'Harbour Kings', shortHome: 'DSF', shortAway: 'HBK', venue: 'Sunset Ground', format: 'T20', score: '—', overs: '—', rate: '—', image: '/images/edgbaston.webp', status: 'upcoming' },
  { id: 'valley-vs-north', home: 'Valley Blazers', away: 'Northern Waves', shortHome: 'VLB', shortAway: 'NTW', venue: 'Parkside Oval', format: 'T20', score: '—', overs: '—', rate: '—', image: '/images/melbourne.webp', status: 'upcoming' },
] as const;
export type DemoMatch = typeof matches[number];
export const buckets = ['0-5', '6-10', '11+'] as const;
export type Bucket = typeof buckets[number];
export const deliveries = [
  { label: '4', detail: 'Driven through the covers for four.', kind: 'boundary' },
  { label: '1', detail: 'Worked into the leg side for one.', kind: 'normal' },
  { label: 'W', detail: 'Caught at midwicket. A wicket for Metro.', kind: 'wicket' },
  { label: '0', detail: 'A dot ball defended back to the bowler.', kind: 'normal' },
  { label: '6', detail: 'Sailed over long-on for six.', kind: 'boundary' },
  { label: '2', detail: 'Two runs into the gap.', kind: 'normal' },
];
export const leaders = [
  { name: 'Aarav Mehta', initials: 'AM', points: 248, accuracy: 82, color: 'mint' },
  { name: 'Nisha Rao', initials: 'NR', points: 226, accuracy: 78, color: 'violet' },
  { name: 'Kabir Shah', initials: 'KS', points: 210, accuracy: 75, color: 'amber' },
  { name: 'You', initials: 'YO', points: 184, accuracy: 72, color: 'mint' },
  { name: 'Mira Sen', initials: 'MS', points: 162, accuracy: 68, color: 'violet' },
];
export const achievements = [
  { name: 'First call', description: 'Submit your first prediction', earned: true },
  { name: 'On a roll', description: 'Make three correct calls in a row', earned: true },
  { name: 'Boundary reader', description: 'Reach ten exact predictions', earned: false },
];
export const initialChat = [
  { id: 'c1', name: 'Nisha Rao', initials: 'NR', text: 'That cover drive was absolutely lovely.', time: '2 min ago', likes: 8 },
  { id: 'c2', name: 'Kabir Shah', initials: 'KS', text: 'Next over could be the turning point 👀', time: '1 min ago', likes: 4 },
  { id: 'c3', name: 'Mira Sen', initials: 'MS', text: 'Going with 6–10 for the next over.', time: 'Just now', likes: 2 },
];
export const initialRooms = [
  { id: 'boundary-club', name: 'Boundary Club', members: 12, code: 'BOUND24', champion: 'Aarav Mehta' },
  { id: 'last-over', name: 'Last Over League', members: 8, code: 'OVER118', champion: 'Nisha Rao' },
];
export const progression = [
  { over: '2', runs: 14 }, { over: '4', runs: 31 }, { over: '6', runs: 49 },
  { over: '8', runs: 65 }, { over: '10', runs: 83 }, { over: '12', runs: 104 }, { over: '14', runs: 124 },
];
export const questions = ['What is the current score?', 'What is the run rate?', 'Who are the current batters?'];
export function demoAnswer(question: string) {
  const q = question.toLowerCase();
  if (/score|wicket|runs/.test(q)) return 'Coastal Strikers are 124/3 after 14.2 overs in this fictional match.';
  if (/rate|rr/.test(q)) return 'The displayed run rate is 8.65 runs per over.';
  if (/batter|batting|who/.test(q)) return 'The demo scoreboard lists Dev Arman (42*) and Rian Vale (28*) as the current batters.';
  return 'This prototype can answer questions about the score, run rate and current batters.';
}
