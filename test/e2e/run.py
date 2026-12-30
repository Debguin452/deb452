import subprocess, time, json, sys, os
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
ASSETS = os.path.join(os.path.dirname(__file__), 'assets')
from playwright.sync_api import sync_playwright

PORT = 8791
BASE = f'http://127.0.0.1:{PORT}'
srv = subprocess.Popen(['node', '--experimental-sqlite', 'test/e2e-server.mjs'], cwd=ROOT, env={**os.environ, 'PORT': str(PORT)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
time.sleep(2.0)
INVITE = subprocess.check_output(['node', '-e', "import('./functions/api/_lib/auth.js').then(async m => process.stdout.write(await m.inviteToken({SESSION_SECRET: 'e2e-secret-e2e-secret', INVITE_CODE: 'let-me-in'})))"], cwd=ROOT).decode()
results = []
def check(name, ok, detail=''):
    results.append((name, bool(ok), detail)); print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''), flush=True)

try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--no-sandbox', '--autoplay-policy=document-user-activation-required'])
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True, service_workers='block', bypass_csp=True)
        errors = []
        for u in ['deb', 'mira']:
            r = ctx.request.post(f'{BASE}/api/auth/register', data={'username': u, 'password': 'password123', 'invite': INVITE}, headers={'origin': BASE})
            check(f'register {u}', r.ok, r.text()[:120])
        # last registration (mira) set the cookie; log back in as deb
        r = ctx.request.post(f'{BASE}/api/auth/login', data={'username': 'deb', 'password': 'password123'}, headers={'origin': BASE})
        check('login deb', r.ok, r.text()[:120])
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        page.goto(BASE); page.wait_for_selector('#app:not([hidden])', timeout=8000)
        check('signed-in app shown', True)

        page.click('#mobileUpload') if page.is_visible('#mobileUpload') else page.click('#fab')
        page.wait_for_selector('#composeDialog[open]')
        page.set_input_files('#file', ['' + ASSETS + '/photo0.jpg', '' + ASSETS + '/video1.webm', '' + ASSETS + '/video2.webm', '' + ASSETS + '/photo1.jpg'])
        page.click('#composePost')
        page.wait_for_function("document.querySelectorAll('.post').length >= 4", timeout=60000)
        page.wait_for_timeout(500)
        check('four uploads landed in the feed', page.locator('.post').count() == 4, str(page.locator('.post').count()))
        page.keyboard.press('Escape')
        page.reload(); page.wait_for_selector('.post', timeout=15000); page.wait_for_timeout(1200)

        badges = page.locator('.soundBadge')
        check('a sound badge exists on each video and only on videos', badges.count() == 2 and page.locator('.post:has(img) .soundBadge').count() == 0, str(badges.count()))
        check('no play badge anywhere', page.locator('.playBadge').count() == 0)
        muted_all = page.evaluate("[...document.querySelectorAll('.postMedia video')].every(v => v.muted)")
        check('videos start muted', muted_all)
        check('badge starts as sound-off', badges.first.get_attribute('aria-pressed') == 'false')

        badges.first.scroll_into_view_if_needed(); page.wait_for_timeout(600)
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/feed_sound_off.png')
        badges.first.click(); page.wait_for_timeout(500)
        check('tapping the badge does not open the viewer', not page.evaluate("document.querySelector('#viewer').open"))
        unmuted = page.evaluate("[...document.querySelectorAll('.postMedia video')].map(v => !v.muted)")
        check('every video follows: all unmuted', all(unmuted) and len(unmuted) == 2, str(unmuted))
        check('all badges show sound-on', page.evaluate("[...document.querySelectorAll('.soundBadge')].every(b => b.getAttribute('aria-pressed') === 'true' && b.classList.contains('on'))"))
        check('badge label updated for accessibility', 'turn sound off' in (badges.first.get_attribute('aria-label') or ''))
        check('toast confirms with mascot', page.locator('#toast .toastPip svg.pip').count() == 1 and 'sound on' in page.inner_text('#toast'))
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/feed_sound_on.png')

        badges.last.scroll_into_view_if_needed(); page.wait_for_timeout(700)
        playing = page.evaluate("[...document.querySelectorAll('.postMedia video')].filter(v => !v.paused && !v.muted).length")
        check('a visible video plays with sound after the toggle', playing >= 1, str(playing))

        page.locator('.postMedia:has(video)').first.scroll_into_view_if_needed()
        page.locator('.postMedia:has(video)').first.click(); page.wait_for_timeout(600)
        check('tapping the video itself still opens the viewer', page.evaluate("document.querySelector('#viewer').open"))
        check('viewer video follows the sound setting', page.evaluate("!document.querySelector('#viewerBody video').muted"))
        page.evaluate("document.querySelector('#viewerBody video').muted = true"); page.wait_for_timeout(200)
        check('muting inside the viewer turns every video off', page.evaluate("[...document.querySelectorAll('.postMedia video')].every(v => v.muted) && [...document.querySelectorAll('.soundBadge')].every(b => b.getAttribute('aria-pressed') === 'false')"))
        page.click('#viewerClose'); page.wait_for_timeout(300)

        badges.first.scroll_into_view_if_needed(); badges.first.click(); page.wait_for_timeout(300)
        badges.first.click(); page.wait_for_timeout(300)
        check('turning it off again mutes everything', page.evaluate("[...document.querySelectorAll('.postMedia video')].every(v => v.muted)"))

        page.request.get(f'{BASE}/__delay?path=/api/users&ms=1800')
        page.click('#mobileFriends'); page.wait_for_timeout(500)
        check('friends skeleton rows show while loading', page.locator('.friendSkeleton').count() == 6, str(page.locator('.friendSkeleton').count()))
        check('friends mascot is thinking while loading', page.locator('#friendsPip svg.pip-thinking').count() == 1)
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/friends_skeleton.png')
        page.wait_for_selector('.friendRow', timeout=8000); page.wait_for_timeout(500)
        check('skeletons replaced by real rows', page.locator('.friendSkeleton').count() == 0 and page.locator('.friendRow').count() == 2)
        check('friends mascot turns happy', page.locator('#friendsPip svg.pip-happy').count() == 1)
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/friends_loaded.png')
        page.request.get(f'{BASE}/__delay?path=/api/users&ms=0')

        page.request.get(f'{BASE}/__delay?path=/api/photos&ms=1800')
        page.locator('.friendRow', has_text='mira').click(); page.wait_for_timeout(500)
        check('profile shows 9 skeleton tiles while loading', page.locator('.skTile').count() == 9, str(page.locator('.skTile').count()))
        check('profile mascot is thinking while loading', page.locator('#profilePip svg.pip-thinking').count() == 1)
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/profile_skeleton.png')
        page.wait_for_selector('#profileGrid .feedState', timeout=8000); page.wait_for_timeout(400)
        check('empty profile shows a sleeping mascot', page.locator('#profileGrid svg.pip-sleeping').count() == 1 and page.locator('.skTile').count() == 0)
        check('profile header mascot is sleeping too', page.locator('#profilePip svg.pip-sleeping').count() == 1)
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/profile_empty.png')
        page.request.get(f'{BASE}/__delay?path=/api/photos&ms=0')
        page.click('#profileClose'); page.wait_for_timeout(300)

        page.locator('.friendRow', has_text='deb').click(); page.wait_for_selector('.profileThumb', timeout=8000); page.wait_for_timeout(900)
        check('profile grid shows the 4 posts', page.locator('.profileThumb').count() == 4, str(page.locator('.profileThumb').count()))
        check('video thumbs get a video marker, not a play button', page.locator('.profileThumb .videoMark').count() == 2 and page.locator('.profileThumb .playBadge').count() == 0)
        check('profile mascot is happy', page.locator('#profilePip svg.pip-happy').count() == 1)
        check('exact post count shown', '4 posts' in page.inner_text('#profilePostCount'))
        page.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/profile_loaded.png')
        page.click('#profileClose'); page.wait_for_timeout(300)

        friends_loaded_before = True
        page.evaluate("1")
        work = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True, service_workers='block', bypass_csp=True)
        w = work.new_page(); native = []
        w.on('pageerror', lambda e: errors.append(str(e)))
        w.on('dialog', lambda d: (native.append(d.type), d.dismiss()))
        work.request.post(f'{BASE}/api/auth/login', data={'username': 'deb', 'password': 'password123'}, headers={'origin': BASE})
        def fresh():
            w.goto(BASE); w.wait_for_selector('.post', timeout=15000); w.wait_for_timeout(600)
        def step(name, fn):
            try:
                fresh(); check(name, fn())
            except Exception as e:
                check(name, False, str(e).split('\n')[0])
        def love():
            w.locator('.loveBtn').first.click(); w.wait_for_timeout(900); fresh()
            return w.locator('.loveBtn').first.get_attribute('aria-pressed') == 'true'
        def comment():
            w.locator('.commentToggle').first.click()
            form = w.locator('.commentForm').first; form.locator('input').fill('hello there'); form.locator('input').press('Enter')
            w.wait_for_timeout(900); fresh(); w.locator('.commentToggle').first.click(); w.wait_for_timeout(700)
            return 'hello there' in w.locator('.commentList').first.inner_text()
        def calendar():
            w.evaluate("() => { const m = document.querySelector('#monthPicker'); m.value = '2001-01'; m.dispatchEvent(new Event('change', {bubbles: true})) }")
            w.wait_for_timeout(1200); return w.locator('.post').count() == 0
        def storage():
            return w.locator('#storageMeter').is_visible() and 'free' in w.inner_text('#storageText')
        def album():
            w.click('#mobileAlbums'); w.fill('#newAlbumName', 'Trip'); w.press('#newAlbumName', 'Enter'); w.wait_for_timeout(1200)
            return 'Trip' in w.inner_text('#albumsDialog')
        def archive():
            before = w.locator('.post').count()
            w.locator('.menuToggle').first.click(); w.locator('.menuArchive').first.click(); w.wait_for_timeout(1200)
            if w.locator('#confirmDialog[open]').count(): w.click('#confirmOk'); w.wait_for_timeout(1200)
            fresh(); return w.locator('.post').count() == before - 1
        def bulk_delete():
            before = w.locator('.post').count()
            w.click('#mobileProfile'); w.wait_for_selector('.profileThumb'); w.click('#profileSelectBtn')
            w.locator('.profileThumb').first.click(); w.click('#selectDelete'); w.click('#confirmOk'); w.wait_for_timeout(1500)
            fresh(); return w.locator('.post').count() == before - 1
        def pills():
            w.click('#mobileProfile'); w.wait_for_selector('#profileTabs', state='visible'); w.wait_for_timeout(600)
            m = w.evaluate("() => { const n = document.querySelector('#profileTabs'); const r = [...n.children].map(b => b.getBoundingClientRect()); return {left: r[0].left - n.getBoundingClientRect().left, widths: r.map(x => Math.round(x.width)), scroll: n.scrollWidth > n.clientWidth} }")
            return m['left'] >= 0 and max(m['widths']) - min(m['widths']) <= 1 and m['scroll']
        step('profile pills are equal, scrollable, first fully visible', pills)
        for name, fn in [('love persists', love), ('comment persists', comment), ('calendar filters to an empty month', calendar),
                         ('storage meter shows free space', storage), ('album can be created', album), ('archive removes from feed', archive),
                         ('bulk delete uses the app dialog', bulk_delete)]:
            step(name, fn)
        check('no browser-native dialogs', not native, str(native))

        ctx2 = b.new_context(viewport={'width': 390, 'height': 844}, service_workers='block', bypass_csp=True)
        page2 = ctx2.new_page()
        ctx2.request.post(f'{BASE}/api/auth/login', data={'username': 'deb', 'password': 'password123'}, headers={'origin': BASE})
        page2.goto(BASE); page2.wait_for_selector('#app:not([hidden])')
        page2.route('**/api/users', lambda route: route.abort())
        page2.click('#mobileFriends'); page2.wait_for_selector('#friendsList .feedState', timeout=8000)
        check('friends error shows a confused mascot with retry', page2.locator('#friendsList svg.pip-confused').count() == 1 and page2.locator('#friendsList button:has-text("try again")').count() == 1)
        page2.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/friends_error.png')
        page2.unroute('**/api/users')
        page2.click('#friendsList button:has-text("try again")'); page2.wait_for_selector('.friendRow', timeout=8000)
        check('retry recovers the friends list', page2.locator('.friendRow').count() == 2)

        ctx3 = b.new_context(viewport={'width': 1280, 'height': 800}, service_workers='block', bypass_csp=True)
        page3 = ctx3.new_page()
        ctx3.request.post(f'{BASE}/api/auth/login', data={'username': 'deb', 'password': 'password123'}, headers={'origin': BASE})
        page3.goto(BASE); page3.wait_for_selector('.post', timeout=15000); page3.wait_for_timeout(1500)
        page3.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/desktop_feed.png')
        check('no uncaught JS errors', not errors, '; '.join(errors)[:300])
        ctx4 = b.new_context(viewport={'width': 390, 'height': 844}, service_workers='allow')
        csp_msgs = []
        page4 = ctx4.new_page()
        page4.on('console', lambda m: csp_msgs.append(m.text) if 'Content Security Policy' in m.text or 'Refused to' in m.text else None)
        ctx4.request.post(f'{BASE}/api/auth/login', data={'username': 'deb', 'password': 'password123'}, headers={'origin': BASE})
        page4.goto(BASE); page4.wait_for_selector('.post', timeout=15000); page4.wait_for_timeout(1500)
        header = page4.request.get(BASE + '/').headers
        check('CSP header is enforced on the page', 'default-src' in header.get('content-security-policy', ''))
        page4.locator('.soundBadge').first.click(); page4.wait_for_timeout(300)
        page4.click('#mobileFriends'); page4.wait_for_selector('.friendRow', timeout=8000)
        page4.locator('.friendRow').first.click(); page4.wait_for_selector('.profileThumb', timeout=8000); page4.wait_for_timeout(500)
        page4.click('#profileClose'); page4.click('#notifyBtn'); page4.wait_for_timeout(800)
        page4.screenshot(path='' + os.path.join(ASSETS, 'shots') + '/notify_dialog.png')
        check('no CSP violations through feed, sound, friends, profile and notifications', not csp_msgs, '; '.join(csp_msgs)[:300])
        sw_ok = page4.evaluate("navigator.serviceWorker.getRegistration().then(r => !!r)")
        check('service worker registered under the CSP', sw_ok)
        b.close()
finally:
    srv.terminate()
    try: out = srv.communicate(timeout=3)[0].decode()[-600:]
    except Exception: out = ''
    if 'error' in out.lower(): print('SERVER LOG:', out)

failed = [r for r in results if not r[1]]
print(f'\n{len(results)-len(failed)}/{len(results)} checks passed')
sys.exit(1 if failed else 0)
