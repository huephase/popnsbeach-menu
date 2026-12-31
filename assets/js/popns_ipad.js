const SERVICE_WORKER_PATH = '/ipad-sw.js';
const SERVICE_WORKER_SCOPE = '/ipad';

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker
            .register(SERVICE_WORKER_PATH, { scope: SERVICE_WORKER_SCOPE })
            .catch((error) => console.warn('Service worker registration failed.', error));
    });
}

const dockedTabs = document.querySelector('#tabs');

dockedTabs.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    const tabs = [...dockedTabs.querySelectorAll('[role="tab"]')];
    const currentIndex = tabs.indexOf(document.activeElement);
    if (currentIndex < 0) return;

    event.preventDefault();
    const nextIndex = event.key === 'ArrowDown'
        ? (currentIndex + 1) % tabs.length
        : (currentIndex - 1 + tabs.length) % tabs.length;
    tabs[nextIndex].focus();
    tabs[nextIndex].click();
});

/* Size the square item images from the live viewport: the largest square that
   fits 90vh, 90vw and one grid column, so the board fills the screen without
   overflowing it. Re-measured on resize, rotation and dock changes. */

const root = document.documentElement;
const stage = document.querySelector('.ipad_stage');
const ipadMenuContent = document.querySelector('#menu-content');
let sizingFrame = 0;

function sizeMenuImages() {
    sizingFrame = 0;
    if (!stage) return;

    const panel = ipadMenuContent?.querySelector('[role="tabpanel"]');
    const stagePad = parseFloat(getComputedStyle(stage).paddingLeft) || 0;
    const imgShare = parseFloat(getComputedStyle(root).getPropertyValue('--img-share')) || 0.62;
    const columnWidth = stage.clientWidth - stagePad * 2;
    const imageColumn = columnWidth * imgShare;
    const size = Math.max(
        120,
        Math.min(window.innerHeight * 0.9, window.innerWidth * 0.9, imageColumn)
    );

    root.style.setProperty('--img-size', `${Math.round(size)}px`);
}

function scheduleImageSizing() {
    if (sizingFrame) return;
    sizingFrame = window.requestAnimationFrame(sizeMenuImages);
}

window.addEventListener('resize', scheduleImageSizing);
window.addEventListener('orientationchange', scheduleImageSizing);
if ('ResizeObserver' in window && stage) {
    new ResizeObserver(scheduleImageSizing).observe(stage);
}
if ('MutationObserver' in window && ipadMenuContent) {
    new MutationObserver(scheduleImageSizing).observe(ipadMenuContent, { childList: true });
}
scheduleImageSizing();

/* Safari never fires an install prompt, so point at Share > Add to Home Screen
   once, and never while already running as the installed app. */

const installHint = document.querySelector('#ipad_install_hint');
const installDismiss = document.querySelector('#ipad_install_dismiss');
const INSTALL_HINT_KEY = 'popns_ipad_install_hint_dismissed';
const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = window.matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone === true;

function hideInstallHint() {
    if (installHint) installHint.hidden = true;
}

if (installHint && isIos && !isStandalone) {
    let dismissed = false;
    try {
        dismissed = window.localStorage.getItem(INSTALL_HINT_KEY) === '1';
    } catch (error) {
        dismissed = false;
    }
    if (!dismissed) installHint.hidden = false;
}

if (installDismiss) {
    installDismiss.addEventListener('click', () => {
        hideInstallHint();
        try {
            window.localStorage.setItem(INSTALL_HINT_KEY, '1');
        } catch (error) {
            /* Storage blocked: the hint simply returns next visit. */
        }
    });
}

window.matchMedia('(display-mode: standalone)').addEventListener('change', (event) => {
    if (event.matches) hideInstallHint();
});
