// the pill nav: the menu on small screens, and whether the contracts are open
const nav = document.querySelector('header.nav'), menu = nav.querySelector('.burger');
const set = (v) => { nav.classList.toggle('open', v); menu.setAttribute('aria-expanded', v); };
menu.onclick = () => set(!nav.classList.contains('open')); for (const a of nav.querySelectorAll('nav a')) a.addEventListener('click', () => set(false));
export const config = fetch('/api/config').then((r) => r.json()).catch(() => null);
config.then((c) => { if (c) document.getElementById('navh').textContent = c.live ? 'live on X Layer' : 'X Layer, soon'; });
