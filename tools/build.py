"""src/app.html 하나로 두 화면을 만듭니다.
   - apps-script/Dashboard.html : Apps Script 대시보드 (접근 키를 템플릿으로 넣음)
   - docs/index.html            : GitHub Pages 홈 화면 앱 (PWA)
사용: python3 tools/build.py   (아이콘이 없으면 Pillow로 만듭니다)"""
import json, os, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
src = (ROOT / 'src' / 'app.html').read_text(encoding='utf-8')
assert '<?' not in src.replace('<!--PWA_HEAD-->', ''), 'Apps Script 템플릿 기호(<?)가 화면 코드에 있으면 안 됩니다.'

gas = src.replace('<!--PWA_HEAD-->', '<script>window.GAS_KEY = <?!= JSON.stringify(key) ?>;</script>')
(ROOT / 'apps-script' / 'Dashboard.html').write_text(gas, encoding='utf-8')

pwa_head = '\n'.join([
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="theme-color" content="#17443f">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
    '<meta name="apple-mobile-web-app-title" content="거래수첩">',
    '<link rel="manifest" href="manifest.webmanifest">',
    '<link rel="apple-touch-icon" href="apple-touch-icon.png">',
    '<link rel="icon" type="image/png" href="icon-192.png">',
])
(ROOT / 'docs' / 'index.html').write_text(src.replace('<!--PWA_HEAD-->', pwa_head), encoding='utf-8')
(ROOT / 'docs' / 'manifest.webmanifest').write_text(json.dumps({
    'name': '거래수첩', 'short_name': '거래수첩', 'start_url': './', 'scope': './', 'display': 'standalone',
    'background_color': '#f3f5f3', 'theme_color': '#17443f', 'lang': 'ko',
    'icons': [{'src': 'icon-192.png', 'sizes': '192x192', 'type': 'image/png'},
              {'src': 'icon-512.png', 'sizes': '512x512', 'type': 'image/png', 'purpose': 'any maskable'}]
}, ensure_ascii=False, indent=2), encoding='utf-8')
(ROOT / 'docs' / '.nojekyll').write_text('', encoding='utf-8')

def icon(size, path):
    from PIL import Image, ImageDraw
    S = size * 4
    im = Image.new('RGB', (S, S), '#17443f'); d = ImageDraw.Draw(im)
    u = S / 32
    tag = [(6*u, 8*u), (17.5*u, 8*u), (26*u, 16.5*u), (16.5*u, 26*u), (8*u, 17.5*u)]
    d.polygon(tag, fill='#f6c945')
    r = 2.3*u; cx, cy = 11.6*u, 12.6*u
    d.ellipse([cx-r, cy-r, cx+r, cy+r], fill='#17443f')
    d.line([(14.2*u, 20.2*u), (19.6*u, 14.8*u)], fill='#17443f', width=int(2.2*u))
    im.resize((size, size), Image.LANCZOS).save(path)
for n, f in [(192, 'icon-192.png'), (512, 'icon-512.png'), (180, 'apple-touch-icon.png')]:
    p = ROOT / 'docs' / f
    if not p.exists():
        icon(n, p)
print('built:', 'apps-script/Dashboard.html', 'docs/index.html', 'docs/manifest.webmanifest')
