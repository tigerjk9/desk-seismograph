#!/usr/bin/env python3
"""책상 지진계 끝까지 눌러 보기(Playwright).

  python3 test/e2e.py [--shots screenshots]   # 폴더 안에서 실행. 정적 서버를 스스로 띄운다.

살피는 것:
  1. 연습 모드: 고요 맞추기 → 쿵 → 지진 기록·도장 → 카드 남기기 → 견주기(예측·순위) → 멈춤·되감기 → 기록 그림 저장
  2. 관측망: 측정 시작 → 결과 QR → 그 QR 그림을 '사진으로 읽기'로 다시 읽어 표에 들어오는지 → 직접 적기 → 추세 문장
  3. 센서 모드: 가짜 DeviceMotion 표본(60Hz, 중력 포함)으로 센서 경로 → 두드림이 지진으로 잡히는지
  4. 센서 값이 안 들어오는 기기: 1.5초 뒤 연습 모드로 바뀌는지
  5. 모바일 390px: 네 화면 모두 가로 스크롤 없음
  6. 서비스 워커: 등록 → 오프라인에서 다시 열기
콘솔 오류·페이지 오류가 하나라도 있으면 실패.
"""
import argparse, base64, json, os, socket, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ap = argparse.ArgumentParser()
ap.add_argument("--shots", default=os.path.join(ROOT, "screenshots"))
a = ap.parse_args()
os.makedirs(a.shots, exist_ok=True)

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

PORT = free_port()
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"], cwd=ROOT,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
URL = f"http://localhost:{PORT}/"
time.sleep(0.8)

results, errors = {}, []
def check(name, ok, detail=""):
    results[name] = {"ok": bool(ok), "detail": detail}
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""))

def watch(pg, tag):
    pg.on("console", lambda m: m.type == "error" and errors.append(f"[{tag}] console: {m.text}"))
    pg.on("pageerror", lambda e: errors.append(f"[{tag}] pageerror: {e}"))

def shot(pg, name):
    pg.screenshot(path=os.path.join(a.shots, name), full_page=False)

FAKE_MOTION = """
(() => {
  window.__knock = 0;
  setInterval(() => {
    if (typeof DeviceMotionEvent === 'undefined') return; // 처음 빈 문서(about:blank)는 보안 문맥이 아니라 없음
    const t = performance.now() / 1000;
    let z = 9.81 + (Math.random() - 0.5) * 0.01;
    const s = t - window.__knock / 1000;
    if (window.__knock && s >= 0 && s < 0.6) z += (window.__knockAmp || 2.0) * Math.exp(-s / 0.2) * Math.sin(2 * Math.PI * 10 * s);
    const e = new DeviceMotionEvent('devicemotion', {
      accelerationIncludingGravity: { x: 0.02, y: -0.01, z }, acceleration: null, interval: 16 });
    window.dispatchEvent(e);
  }, 16);
})();
"""

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/opt/pw-browsers/chromium")

        # ---------- 1·2. 데스크톱 연습 모드 ----------
        ctx = b.new_context(viewport={"width": 1366, "height": 860}, locale="ko-KR", accept_downloads=True)
        pg = ctx.new_page(); watch(pg, "desktop")
        pg.goto(URL + "?nosw", wait_until="networkidle")
        pg.wait_for_timeout(400)
        shot(pg, "desktop-start.png")
        check("시작 화면이 보인다", pg.is_visible("#start"))
        pg.click("#start-practice")
        check("고요 맞추기 화면", pg.is_visible("#calib"))
        pg.wait_for_selector("#calib", state="hidden", timeout=6000)
        noise = pg.evaluate("window.__dsm.state.noise")
        check("고요 맞추기 끝 · 문턱 계산", noise["threshold"] > 0 and noise["mean"] >= 0, json.dumps(noise))
        check("연습 모드 표시", pg.inner_text("#mode-badge") == "연습 모드(흉내)")
        pg.wait_for_timeout(1500)
        check("조용할 때는 지진이 잡히지 않는다", pg.evaluate("window.__dsm.state.stamps.length") == 0)

        pg.click("#thump-btn")
        pg.wait_for_selector("#quake-form", state="visible", timeout=4000)
        st = pg.evaluate("window.__dsm.state.stamps")
        check("쿵 → 지진 1건 기록", len(st) == 1, f"peak={st[0]['peak']:.3f} level={st[0]['level']} dur={st[0]['duration']:.2f}")
        pg.wait_for_timeout(300)
        shot(pg, "desktop-drum-quake.png")
        pg.fill("#quake-name", "사전 떨어뜨리기 지진")
        pg.fill("#quake-what", "30cm에서 국어사전을 떨어뜨림")
        pg.click("#quake-form button[type=submit]")
        check("카드 저장 → 탭 숫자 1", pg.inner_text("#card-count") == "1")
        check("도장에 이름이 붙는다", pg.evaluate("window.__dsm.state.stamps[0].name") == "사전 떨어뜨리기 지진")

        # 드럼 위를 끌어 '의자 끌기' 흉내
        box = pg.locator("#drum").bounding_box()
        pg.mouse.move(box["x"] + 100, box["y"] + 100); pg.mouse.down()
        for i in range(30):
            pg.mouse.move(box["x"] + 100 + (i % 2) * 300, box["y"] + 100 + (i % 3) * 60, steps=2)
            pg.wait_for_timeout(20)
        pg.mouse.up()
        pg.wait_for_function("window.__dsm.state.stamps.length >= 2", timeout=5000)
        pg.wait_for_selector("#quake-form", state="visible")
        pg.fill("#quake-name", "의자 끌기 지진")
        pg.fill("#quake-what", "의자를 끌며 일어남")
        pg.click("#quake-form button[type=submit]")
        check("두 번째 카드", pg.inner_text("#card-count") == "2")

        pg.keyboard.press("Space")  # 연습 모드 단축키(초점이 단추에 있으면 단추가 먼저 받음)
        pg.click("#tab-compare")
        pg.fill("#predict", "의자 끌기")
        cards = pg.locator(".card").count()
        verdict = pg.inner_text("#verdict")
        check("견주기: 카드 2장·순위·예측 비교", cards == 2 and "예측: 의자 끌기" in verdict and pg.locator(".card.top").count() == 1, verdict)
        shot(pg, "desktop-compare.png")

        # 겹쳐 보기: 책상 위(큰 쿵) vs 내진 모형 위(작은 쿵)
        pg.click("#tab-drum")
        for place, strength, name in [("책상 위", 2.2, "책상 위 사전"), ("내진 모형 위", 0.6, "스펀지 모형 사전")]:
            n0 = pg.evaluate("window.__dsm.state.stamps.length")
            pg.evaluate(f"window.__dsm.state.source.thump({strength})")
            pg.wait_for_function(f"window.__dsm.state.stamps.length > {n0}", timeout=6000)
            pg.wait_for_selector("#quake-form", state="visible")
            pg.fill("#quake-name", name); pg.select_option("#quake-place", place)
            pg.click("#quake-form button[type=submit]")
        pg.click("#tab-overlay")
        pg.wait_for_timeout(300)
        a_lbl = pg.eval_on_selector("#ov-a", "s => s.options[s.selectedIndex].text")
        b_lbl = pg.eval_on_selector("#ov-b", "s => s.options[s.selectedIndex].text")
        sent = pg.inner_text("#ov-sentence")
        check("겹쳐 보기: 기본으로 A=책상 위, B=내진 모형 위", "책상 위" in a_lbl and "내진 모형 위" in b_lbl, f"{a_lbl} / {b_lbl}")
        check("겹쳐 보기: 견주는 문장·표 2줄", "내진 모형 위" in sent and ("작아요" in sent or "커요" in sent or "같아요" in sent)
              and pg.locator("#ov-rows tr").count() == 2, sent)
        dt = pg.evaluate("(() => { const c = JSON.parse(localStorage.getItem('dsm.cards.v1')).slice(-1)[0]; return [c.dt, c.trace.length, c.place]; })()")
        check("새 카드는 0.02초 칸 떨림·장소를 담는다", dt[0] == 0.02 and dt[1] > 40 and dt[2] == "내진 모형 위", json.dumps(dt, ensure_ascii=False))
        shot(pg, "desktop-overlay.png")
        pg.check("input[name=ov-align][value=start]")
        pg.wait_for_timeout(200)
        with pg.expect_download() as dl:
            pg.click("#ov-png")
        png_path = dl.value.path()
        # 아래 띠 문장이 왼쪽부터 제대로 찍혔는지: 띠 안 밝은 글자 픽셀이 x 24~400에 있어야 한다
        foot_ok = pg.evaluate("""async (b64) => {
          const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
          const x = c.getContext('2d'); x.drawImage(img, 0, 0);
          const d = x.getImageData(24, 640, 376, img.height - 640).data;
          let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i+1] > 200) n++;
          return n;
        }""", __import__('base64').b64encode(open(png_path, "rb").read()).decode())
        check("겹친 그림 PNG(아래 띠 문장이 보임)", open(png_path, "rb").read(8).startswith(b"\x89PNG") and foot_ok > 500, f"{dl.value.suggested_filename} 글자 픽셀 {foot_ok}")
        pg.set_input_files("#real-file", os.path.join(ROOT, "icons", "icon-512.png"))
        pg.fill("#real-caption", "시험용 그림")
        pg.wait_for_timeout(500)
        ok_img = pg.evaluate("document.getElementById('real-img').naturalWidth > 0")
        check("진짜 지진 기록 그림을 불러와 A와 나란히", ok_img and pg.is_visible("#real-side") and pg.inner_text("#real-cap") == "시험용 그림"
              and "우리 교실 기록(A)" in pg.inner_text("#mine-cap"), pg.inner_text("#mine-cap"))
        pg.locator("#real-side").scroll_into_view_if_needed()
        shot(pg, "desktop-overlay-real.png")
        pg.set_input_files("#real-file", {"name": "깨진.png", "mimeType": "image/png", "buffer": b"not a picture"})
        pg.wait_for_timeout(500)
        check("깨진 그림 파일은 알리고 나란히 칸을 닫는다", not pg.is_visible("#real-side") and "열 수 없어요" in pg.inner_text("#toast"), pg.inner_text("#toast"))
        # 사람이 고른 카드는 칸마다 따로 유지: A만 바꾸고 다시 그려도 A는 그대로, B는 기본값 그대로
        first_id = pg.eval_on_selector("#ov-a", "s => s.options[s.options.length - 1].value")
        pg.select_option("#ov-a", first_id)
        b_before = pg.eval_on_selector("#ov-b", "s => s.value")
        pg.click("#tab-drum"); pg.click("#tab-overlay"); pg.wait_for_timeout(200)
        check("고른 A는 탭을 오가도 그대로", pg.eval_on_selector("#ov-a", "s => s.value") == first_id
              and pg.eval_on_selector("#ov-b", "s => s.value") == b_before)

        pg.click("#tab-drum")
        pg.click("#pause-btn")
        check("멈춤 → 되감기 막대", pg.is_visible("#rewind-wrap"))
        mx = float(pg.get_attribute("#rewind", "max"))
        pg.evaluate(f"(() => {{ const r = document.getElementById('rewind'); r.value = '{min(3, mx)}'; r.dispatchEvent(new Event('input')); }})()")
        pg.wait_for_timeout(200)
        shot(pg, "desktop-rewind.png")
        check("되감기 표시", "초 전" in pg.inner_text("#rewind-out") or mx == 0, pg.inner_text("#rewind-out"))
        n_before = pg.evaluate("window.__dsm.state.ts.length"); pg.wait_for_timeout(500)
        check("멈춘 동안 기록하지 않는다", pg.evaluate("window.__dsm.state.ts.length") == n_before)
        pg.click("#pause-btn")

        with pg.expect_download() as dl:
            pg.click("#png-btn")
        path = dl.value.path()
        head = open(path, "rb").read(8)
        size = os.path.getsize(path)
        check("기록 그림 PNG 내려받기", head.startswith(b"\x89PNG") and size > 20000, f"{dl.value.suggested_filename} {size}B")
        os.replace(path, os.path.join(a.shots, "record-export.png"))

        # 카드를 쓰는 중에 새 지진이 와도 카드는 앞 지진 그대로
        pg.click("#thump-btn")
        pg.wait_for_selector("#quake-form", state="visible", timeout=4000)
        first = pg.evaluate("window.__dsm.state.pending.stamp.peakAt")
        pg.fill("#quake-name", "쓰는 중")
        pg.click("#thump-btn"); pg.wait_for_timeout(2600)
        check("카드 쓰는 중 새 지진 → 카드·글 그대로", pg.evaluate("window.__dsm.state.pending.stamp.peakAt") == first and pg.input_value("#quake-name") == "쓰는 중",
              pg.inner_text("#toast"))
        pg.click("#quake-skip")

        # 관측망
        pg.click("#tab-network")
        pg.fill("#st-name", "");  pg.fill("#st-dist", "2")
        pg.click("#st-start"); pg.click("#st-qr")
        check("이름을 비우면 거리로 이름을 만든다", pg.inner_text("#qr-text").startswith("2m 관측소"), pg.inner_text("#qr-text"))
        pg.fill("#st-dist", "-3"); pg.click("#st-qr")
        check("거리 범위 밖 → 0~100으로 맞추고 알림", pg.input_value("#st-dist") == "0" and "0~100" in pg.inner_text("#toast"), pg.inner_text("#toast"))
        pg.fill("#st-name", "복도 2번"); pg.fill("#st-dist", "4")
        pg.click("#st-start")
        pg.click("#tab-drum"); pg.click("#thump-btn"); pg.wait_for_timeout(1500); pg.click("#tab-network")
        pg.click("#st-qr")
        check("결과 QR이 그려진다", pg.is_visible("#qr-box") and pg.evaluate("document.getElementById('qr').width") > 100, pg.inner_text("#qr-text"))
        data_url = pg.evaluate("document.getElementById('qr').toDataURL('image/png')")
        qr_png = os.path.join(tempfile.mkdtemp(), "qr.png")
        open(qr_png, "wb").write(base64.b64decode(data_url.split(",", 1)[1]))
        pg.set_input_files("#qr-file", qr_png)
        pg.wait_for_function("document.querySelectorAll('#st-rows tr').length >= 1", timeout=8000)
        row = pg.inner_text("#st-rows tr")
        check("QR 사진으로 읽어 표에 들어온다(한글 이름 왕복)", "복도 2번" in row and "4" in row, row.replace("\t", " | "))
        pg.click("summary")
        for name, dist, peak in [("교실 앞", "0", "1.6"), ("계단 옆", "8", "0.15")]:
            pg.fill("#m-name", name); pg.fill("#m-dist", dist); pg.fill("#m-peak", peak)
            pg.click("#manual-form button[type=submit]")
        pg.wait_for_timeout(300)
        rows = pg.locator("#st-rows tr").count()
        trend = pg.inner_text("#trend")
        check("관측소 3곳 · 추세 문장", rows == 3 and len(trend) > 5, trend)
        shot(pg, "desktop-network.png")
        ctx.close()

        # ---------- 3. 센서 모드(가짜 DeviceMotion) ----------
        ctx = b.new_context(viewport={"width": 1366, "height": 860}, locale="ko-KR")
        ctx.add_init_script(FAKE_MOTION)
        pg = ctx.new_page(); watch(pg, "sensor")
        pg.goto(URL + "?nosw", wait_until="networkidle")
        pg.click("#start-sensor")
        pg.wait_for_selector("#calib", state="visible", timeout=3000)  # 단추 처리가 비동기라 먼저 '보임'을 기다린다
        pg.wait_for_selector("#calib", state="hidden", timeout=6000)
        pg.wait_for_timeout(1800)
        mode = pg.evaluate("window.__dsm.state.mode")
        check("센서 모드 유지(표본이 들어옴)", mode == "sensor" and pg.inner_text("#mode-badge") == "센서로 기록 중", mode)
        check("중력은 걸러져 고요할 때 지진 없음", pg.evaluate("window.__dsm.state.stamps.length") == 0,
              f"noise={pg.evaluate('window.__dsm.state.noise')}")
        pg.evaluate("window.__knock = performance.now()")
        try:
            pg.wait_for_function("window.__dsm.state.stamps.length >= 1", timeout=8000)
            s0 = pg.evaluate("window.__dsm.state.stamps[0]")
            check("두드림(최대 2 m/s²) → 지진으로 잡힘", 0.8 < s0["peak"] < 3.5 and s0["level"] >= 3, f"peak={s0['peak']:.2f} level={s0['level']}")
        except Exception as ex:  # 실패해도 나머지 시험은 계속하고, 무엇이 들어왔는지 남긴다
            check("두드림(최대 2 m/s²) → 지진으로 잡힘", False,
                  f"{type(ex).__name__}; mode={pg.evaluate('window.__dsm.state.mode')} count={pg.evaluate('window.__dsm.state.source && window.__dsm.state.source.count')} max={pg.evaluate('window.__dsm.state.sessionMax')}")
        pg.wait_for_timeout(300)
        shot(pg, "desktop-sensor-quake.png")
        pg.click("#calib-btn")
        pg.wait_for_timeout(1000)
        pg.evaluate("window.__knock = performance.now()")
        pg.wait_for_selector("#calib", state="hidden", timeout=6000)
        n2 = pg.evaluate("window.__dsm.state.noise")
        check("맞추는 중 두드림 → 문턱 유지·다시 맞추기 안내", n2["threshold"] < 0.1 and n2["disturbed"] and "다시 맞추기" in pg.inner_text("#toast"),
              f"threshold={n2['threshold']:.3f}")
        pg.wait_for_timeout(1200)
        before = pg.evaluate("window.__dsm.state.stamps.length")
        pg.mouse.click(400, 300)  # 화면을 누른 손 떨림과 함께
        pg.evaluate("window.__knock = performance.now() - 50")
        pg.wait_for_timeout(2500)
        check("센서 모드: 화면을 누른 떨림은 지진에서 뺀다", pg.evaluate("window.__dsm.state.stamps.length") == before, pg.inner_text("#toast"))
        pg.wait_for_timeout(1500)
        pg.evaluate("window.__knock = performance.now()")
        pg.wait_for_function(f"window.__dsm.state.stamps.length > {before}", timeout=8000)
        check("손을 뗀 뒤 두드림은 다시 잡힌다", True)
        pg.wait_for_timeout(2500)
        mx0 = pg.evaluate("window.__dsm.state.sessionMax")
        pg.evaluate("window.__knockAmp = 5; window.__knock = performance.now() + 30")  # 앞 지진보다 큰 떨림이 터치 신호보다 먼저 오는 경우
        pg.wait_for_timeout(100)
        pg.mouse.click(400, 300)
        pg.wait_for_timeout(2500)
        mx1 = pg.evaluate("window.__dsm.state.sessionMax")
        check("떨림 70ms 뒤 터치 → '가장 큰 흔들림'이 그대로", abs(mx1 - mx0) < 1e-9, f"{mx0:.3f} → {mx1:.3f}")
        pg.evaluate("window.__knock = performance.now()")  # 같은 큰 떨림을 손대지 않고 주면 올라가야 시험이 의미 있다
        pg.wait_for_timeout(2500)
        mx2 = pg.evaluate("window.__dsm.state.sessionMax")
        check("(대조) 손대지 않은 큰 떨림은 '가장 큰 흔들림'을 올린다", mx2 > mx0 + 0.5, f"{mx0:.3f} → {mx2:.3f}")
        ctx.close()

        # ---------- 4. 센서 값이 없는 기기 ----------
        ctx = b.new_context(viewport={"width": 1366, "height": 860}, locale="ko-KR")
        pg = ctx.new_page(); watch(pg, "nosensor")
        pg.goto(URL + "?nosw", wait_until="networkidle")
        pg.click("#start-sensor")
        pg.wait_for_timeout(2200)
        check("센서 값 없음 → 연습 모드로 바뀜", pg.evaluate("window.__dsm.state.mode") == "practice", pg.inner_text("#toast"))
        ctx.close()

        # ---------- 4-2. 웹캠이 남지 않는지(가짜 카메라) ----------
        b2 = p.chromium.launch(executable_path="/opt/pw-browsers/chromium",
                               args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        ctx = b2.new_context(viewport={"width": 1366, "height": 860}, locale="ko-KR")
        ctx.grant_permissions(["camera"], origin=URL.rstrip("/"))
        ctx.add_init_script("""(() => { const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__streams = [];
          navigator.mediaDevices.getUserMedia = async (c) => { const s = await g(c); window.__streams.push(s); return s; }; })();""")
        pg = ctx.new_page(); watch(pg, "cam")
        live = "window.__streams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length"
        pg.goto(URL + "?nosw&practice=1", wait_until="networkidle")
        pg.wait_for_selector("#calib", state="hidden", timeout=6000)
        pg.click("#tab-network")
        pg.click("#cam-btn"); pg.click("#cam-btn", force=True, no_wait_after=True)
        pg.wait_for_timeout(1500)
        n_on = pg.evaluate(live)
        pg.click("#tab-drum"); pg.wait_for_timeout(500)
        check("웹캠 두 번 누르고 탭 이동 → 카메라 모두 꺼짐", n_on <= 1 and pg.evaluate(live) == 0, f"켜진 수 {n_on} → {pg.evaluate(live)}")
        pg.click("#tab-network"); pg.click("#cam-btn"); pg.click("#tab-compare"); pg.wait_for_timeout(1500)
        check("켜는 사이 탭 이동 → 카메라 꺼짐", pg.evaluate(live) == 0)
        ctx.close(); b2.close()

        # ---------- 4-3. 저장소가 막힌 브라우저 ----------
        ctx = b.new_context(viewport={"width": 1366, "height": 860}, locale="ko-KR")
        ctx.add_init_script("Storage.prototype.setItem = function () { throw new DOMException('blocked', 'SecurityError'); };")
        pg = ctx.new_page(); watch(pg, "nostore")
        pg.goto(URL + "?nosw&practice=1", wait_until="networkidle")
        pg.wait_for_selector("#calib", state="hidden", timeout=6000)
        pg.click("#thump-btn"); pg.wait_for_selector("#quake-form", state="visible", timeout=4000)
        pg.click("#quake-form button[type=submit]")
        t1 = pg.inner_text("#toast")
        pg.click("#tab-compare")
        check("저장이 막혀도 카드가 보이고 사실대로 알림", pg.locator(".card").count() == 1 and "저장되지 않" in t1, t1)
        ctx.close()

        # ---------- 5. 모바일 390px ----------
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2, locale="ko-KR")
        pg = ctx.new_page(); watch(pg, "mobile")
        pg.goto(URL + "?nosw", wait_until="networkidle")
        shot(pg, "mobile-start.png")
        pg.tap("#start-practice")
        pg.wait_for_selector("#calib", state="hidden", timeout=6000)
        pg.tap("#drum")
        pg.wait_for_selector("#quake-form", state="visible", timeout=4000)
        pg.wait_for_timeout(300)
        shot(pg, "mobile-drum-quake.png")
        bg = pg.eval_on_selector("#quake-place", "e => getComputedStyle(e).backgroundColor + '|' + getComputedStyle(e).color")
        check("장소 선택 상자는 밝은 바탕에 진한 글자", bg == "rgb(255, 250, 240)|rgb(43, 33, 24)", bg)
        overflow = {}
        pg.tap("#quake-form button[type=submit]")
        n0 = pg.evaluate("window.__dsm.state.stamps.length")
        pg.evaluate("window.__dsm.state.source.thump(0.6)")
        pg.wait_for_function(f"window.__dsm.state.stamps.length > {n0}", timeout=6000)
        pg.wait_for_selector("#quake-form", state="visible")
        pg.fill("#quake-name", "스펀지 모형 위에 사전 떨어뜨리기 두 번째")
        pg.select_option("#quake-place", "내진 모형 위")
        pg.tap("#quake-form button[type=submit]")
        pg.wait_for_timeout(2600)  # 알림이 사라진 뒤 찍기
        for tab in ("drum", "compare", "overlay", "network"):
            pg.tap(f"#tab-{tab}")
            pg.wait_for_timeout(300)
            overflow[tab] = pg.evaluate("document.documentElement.scrollWidth")
            if tab != "drum":
                shot(pg, f"mobile-{tab}.png")
        check("모바일 390px 가로 넘침 없음(네 화면)", all(v <= 390 for v in overflow.values()), json.dumps(overflow))
        ctx.close()

        # ---------- 6. 서비스 워커·오프라인 ----------
        ctx = b.new_context(viewport={"width": 1000, "height": 700}, locale="ko-KR")
        pg = ctx.new_page(); watch(pg, "sw")
        pg.goto(URL, wait_until="networkidle")
        ok = pg.evaluate("navigator.serviceWorker.ready.then(() => true)")
        pg.wait_for_timeout(1000)
        ctx.set_offline(True)
        pg.reload(wait_until="load")
        pg.wait_for_timeout(500)
        check("서비스 워커 등록 → 오프라인에서도 열림", ok and pg.is_visible("#start-practice"))
        ctx.close()
        b.close()
finally:
    srv.terminate()

check("콘솔·페이지 오류 0", not errors, "; ".join(errors[:5]))
with open(os.path.join(a.shots, "e2e.json"), "w", encoding="utf-8") as f:
    json.dump({"results": results, "errors": errors}, f, ensure_ascii=False, indent=2)
failed = [k for k, v in results.items() if not v["ok"]]
print(f"\n{len(results) - len(failed)}/{len(results)} 통과")
sys.exit(1 if failed else 0)
