export const C = {
  ink: '#1C2431',
  ink2: '#3A4557',
  muted: '#667085',
  bg: '#EDF0F4',
  card: '#FFFFFF',
  line: '#D5DBE3',
  plate: '#F6C90E',
  plateInk: '#14171C',
  green: '#1F8A5B',
  orange: '#D9822B',
  alert: '#C93B32',
  focus: '#2A5BD7',
};

// Indian digit grouping (12,34,567) without depending on Intl support in the JS engine.
export function inr(n) {
  const s = String(Math.round(Number(n) || 0));
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  return '₹' + (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3 : last3);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function stamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const h = d.getHours();
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
