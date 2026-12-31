/* Service worker for the /ipad presentation surface.
   Registered with scope "/ipad", so it never controls the rest of the site. */

const CACHE_VERSION = 'popns-ipad-v12';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const IMAGE_CACHE = `${CACHE_VERSION}-images`;
const START_URL = '/ipad';

const SHELL_ASSETS = [
    START_URL,
    '/assets/css/popns_resets.css',
    '/assets/css/popns_ipad.css?v=12',
    '/assets/js/popns_tabs.js',
    '/assets/js/popns_ipad.js?v=12',
    '/assets/manifest-ipad.webmanifest',
    '/assets/imgs/popns_beach_logo_web.svg',
    '/assets/imgs/favicon.png',
    '/assets/imgs/ipad_icon_180.png',
    '/assets/imgs/ipad_icon_192.png',
    '/assets/imgs/ipad_icon_512.png',
    '/assets/imgs/ipad_icon_maskable_512.png',
    '/assets/imgs/popns_pattern_1.png',
    '/assets/imgs/popns_pattern_2.png',
    '/assets/imgs/popns_pattern_3.png',
    '/assets/imgs/popns_pattern_4.png',
    '/assets/imgs/popns_pattern_5.png',
    '/menu_data/tabs_order.csv',
    '/menu_data/main_menu.csv',
    '/menu_data/bowls_menu.csv',
    '/menu_imgs/tabs/tabs_highlight_bowls.png',
    '/menu_imgs/tabs/tabs_highlight_breakfast.png',
    '/menu_imgs/tabs/tabs_highlight_coffee.png',
    '/menu_imgs/tabs/tabs_highlight_desserts.png',
    '/menu_imgs/tabs/tabs_highlight_drinks.png',
    '/menu_imgs/tabs/tabs_highlight_fresh_juices.png',
    '/menu_imgs/tabs/tabs_highlight_matcha.png',
    '/menu_imgs/tabs/tabs_highlight_sandwiches.png',
    '/menu_imgs/tabs/tabs_highlight_snacks.png',
    '/menu_imgs/tabs/tabs_highlight_water.png'
];

const MENU_IMAGES = [
    '/menu_imgs/avocado_toast.jpg',
    '/menu_imgs/beach_nut.jpg',
    '/menu_imgs/berry_blessed.jpg',
    '/menu_imgs/brekkie_wrap.jpg',
    '/menu_imgs/chia_cup.jpg',
    '/menu_imgs/cloud_matcha.jpg',
    '/menu_imgs/coco_loco.jpg',
    '/menu_imgs/fruit_salad.jpg',
    '/menu_imgs/greek_yogurt_ice_cream.jpg',
    '/menu_imgs/green_glow.jpg',
    '/menu_imgs/iced_tea.jpg',
    '/menu_imgs/kids_meal.jpg',
    '/menu_imgs/med_bowl.jpg',
    '/menu_imgs/ocean_swirl.jpg',
    '/menu_imgs/orange_juice.jpg',
    '/menu_imgs/overnight_oats.jpg',
    '/menu_imgs/pb_j.jpg',
    '/menu_imgs/pomegranate_pineapple_juice.jpg',
    '/menu_imgs/popns_acai.jpg',
    '/menu_imgs/popns_a%C3%A7ai.jpg',
    '/menu_imgs/popns_chick.jpg',
    '/menu_imgs/popns_placeholder.jpg',
    '/menu_imgs/protein_balls.jpg',
    '/menu_imgs/protein_rye.jpg',
    '/menu_imgs/protein_yogurt.jpg',
    '/menu_imgs/purple_paradise.jpg',
    '/menu_imgs/smoked_turkey_rye.jpg',
    '/menu_imgs/sol_bowl.jpg',
    '/menu_imgs/spicy_feta_eggs.jpg',
    '/menu_imgs/steak_sando.jpg',
    '/menu_imgs/traditional_matcha.jpg',
    '/menu_imgs/tropical_supply.jpg',
    '/menu_imgs/tuna_avo.jpg',
    '/menu_imgs/vitamin_sea.jpg',
    '/menu_imgs/watermelon_juice.jpg',
    '/menu_imgs/zen_bowl.jpg'
];

async function precache(cacheName, urls) {
    const cache = await caches.open(cacheName);
    await Promise.all(urls.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
}

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        await Promise.all([
            precache(SHELL_CACHE, SHELL_ASSETS),
            precache(IMAGE_CACHE, MENU_IMAGES)
        ]);
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(
            names
                .filter((name) => name.startsWith('popns-ipad-') && name !== SHELL_CACHE && name !== IMAGE_CACHE)
                .map((name) => caches.delete(name))
        );
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    if (request.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const response = await fetch(request);
                if (response.ok) {
                    const cache = await caches.open(SHELL_CACHE);
                    await cache.put(START_URL, response.clone());
                }
                return response;
            } catch (error) {
                const cached = await caches.match(START_URL);
                return cached || Response.error();
            }
        })());
        return;
    }

    if (url.pathname.startsWith('/menu_imgs/')) {
        event.respondWith((async () => {
            const cached = await caches.match(request);
            if (cached) return cached;
            const response = await fetch(request);
            if (response.ok) {
                const cache = await caches.open(IMAGE_CACHE);
                await cache.put(request, response.clone());
            }
            return response;
        })());
        return;
    }

    event.respondWith((async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return fetch(request);
    })());
});
