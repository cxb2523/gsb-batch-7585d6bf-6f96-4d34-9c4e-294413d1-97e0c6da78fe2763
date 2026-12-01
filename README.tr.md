# cinematic-3d-video (Türkçe)

[![CI](https://github.com/cumalibilgic/cinematic-3d-video/actions/workflows/ci.yml/badge.svg)](https://github.com/cumalibilgic/cinematic-3d-video/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/cumalibilgic/cinematic-3d-video)](https://github.com/cumalibilgic/cinematic-3d-video/releases)
[![License: MIT](https://img.shields.io/github/license/cumalibilgic/cinematic-3d-video)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-22%2B-339933)
![npm dependencies: 0](https://img.shields.io/badge/npm%20dependencies-0-brightgreen)

**Bir cümle yaz, render edilmiş 3D videoyu al.** Claude'a *"AURORA için parlayan halkalı, 10 saniyelik sinematik bir
intro yap, dikey 1080x1920"* de; bu skill sayesinde sahneyi o yazar, kare kare render eder ve sana MP4 verir.

| Logo/başlık açılışı | Ürün tanıtımı (turntable) | Kamera turu (fly-through) |
|---|---|---|
| ![Logo/başlık açılışı](examples/title-reveal/preview.gif) | ![Ürün tanıtımı](examples/product-turntable/preview.gif) | ![Kamera turu](examples/fly-through/preview.gif) |

<sub>Bu skill ile render edildi (`examples/`, her biri 5 sn, 960x540, `--scale 2`); burada küçük GIF olarak gösteriliyor.</sub>

Claude'a **3D animasyon tarzı videolar** (logo/başlık açılışları, ürün tanıtımları, soyut hareket grafikleri, kamera
turları) yapmayı öğreten bir skill. Claude kodla bir Three.js sahnesi yazar, sahne headless Chrome'da kare kare
render edilir ve ffmpeg ile MP4'e çevrilir. Fotogerçekçi işler için Blender yolu da eklidir.

English: [README.md](README.md)

```
sahne.html (Three.js)  --window.seek(t)-->  scripts/render.mjs  -->  headless Chrome  -->  ffmpeg  -->  video.mp4
```

Render aracı gerçek zamanlı kayıt yapmaz, zamanı kare kare kendisi ilerletir. Bu yüzden çıktı her bilgisayarda aynıdır
ve ağır sahneler bile takılmadan çıkar. npm bağımlılığı yoktur; Node 22+, ffmpeg ve Chrome/Edge yeterlidir.

## Kurulum

**Claude Code, plugin olarak** (önerilen). Claude Code'un içinde şunu çalıştır:

```
/plugin install cinematic-3d-video --marketplace cumalibilgic/cinematic-3d-video
```

Claude Code sürümün 2.1.275'ten eskiyse önce marketplace'i ekle:

```
/plugin marketplace add cumalibilgic/cinematic-3d-video
/plugin install cinematic-3d-video@cinematic-3d-video
```

Sonradan güncellemek için önce marketplace'i, sonra plugin'i yenile ve Claude Code'u yeniden başlat:

```bash
claude plugin marketplace update cinematic-3d-video
claude plugin update cinematic-3d-video@cinematic-3d-video
```

**Claude Code, skill klasörü olarak** (ya bunu ya plugin'i kullan, ikisini birden değil):

```powershell
# macOS / Linux
git clone https://github.com/cumalibilgic/cinematic-3d-video ~/.claude/skills/cinematic-3d-video
# Windows (PowerShell)
git clone https://github.com/cumalibilgic/cinematic-3d-video "$env:USERPROFILE\.claude\skills\cinematic-3d-video"
```

**Claude.ai / masaüstü uygulaması:** son sürümdeki
[`cinematic-3d-video.zip`](https://github.com/cumalibilgic/cinematic-3d-video/releases/latest/download/cinematic-3d-video.zip)
dosyasını indirip *Ayarlar, Yetenekler (Skills)* bölümünden yükle. Kendin hazırlamak istersen `cinematic-3d-video`
klasörünü ziple. Skill'in Node, ffmpeg ve Chrome çalıştırabilen bir oturumda olması gerekir (en rahatı Claude Code).
Zip'in içinde, `SKILL.md` dosyasını barındıran `cinematic-3d-video` klasörü olmalı.

**Gereksinimler (Windows):**

```powershell
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
```

Kurulumdan sonra yeni bir terminal aç. Chrome veya Edge kuruluysa otomatik bulunur.

**Gereksinimler (macOS):** `brew install node ffmpeg` ve `brew install --cask google-chrome`.

Node.js 22+ gerekir; ffmpeg ve Chrome/Edge'in güncel bir sürümü yeterlidir. Blender isteğe bağlıdır (4.x ya da 5.x;
Windows'ta `winget install BlenderFoundation.Blender`, macOS'ta blender.org). GPU şart değildir ama render'ı çok
hızlandırır; log hangi WebGL renderer'ın kullanıldığını yazar.

## Ne isteyebilirsin

Skill kurulduktan sonra aşağıdaki komutları bilmen gerekmez; videoyu anlatman yeter, komutları Claude çalıştırır.
Başlamak için birkaç prompt:

- *"'AURORA' için 10 saniyelik, parlayan halkalı, yavaş kamera dönüşlü sinematik 3D intro yap, dikey 1080x1920."*
- *"Yansıtıcı bir zeminde, parlak siyah kablosuz kulaklık kutusunun 6 saniyelik dönen ürün tanıtımı, yumuşak stüdyo ışığı."*
- *"Havada süzülen küplerden oluşan neon bir şehirde 15 saniyelik kamera turu, 4k, hareket bulanıklığıyla."*
- *"YouTube videolarımın üstüne koyabileceğim, 'NOVA' için arka planı saydam bir logo animasyonu."*
- *"`muzik.mp3` ile birlikte atan soyut bir döngü, Instagram için kare format."*

Claude tam render'dan önce karelerden oluşan tek bir kontak sayfasına bakar. Böylece uzun render'ı beklemeden
görünümü yönlendirebilirsin ("ışık daha sıcak olsun", "kamera daha yavaş").

## Hızlı başlangıç

```powershell
# 1. Gerekli yerel araçların bulunup bulunmadığını kontrol et
node scripts\render.mjs --doctor

# 2. WebGL ve video kodlamayı dene (2 saniyelik video)
node scripts\render.mjs templates\smoke-test.html --out smoke.mp4 --duration 2 --width 640 --height 360

# 3. Başlangıç sahnesini kopyala ve birkaç kareye bak
Copy-Item -Recurse templates\starter my-video
node scripts\render.mjs my-video\index.html --stills 0,3,5.6,7.5 --out my-video\stills

# 4. Tam videoyu render et (--scale 2: daha pürüzsüz kenarlar)
node scripts\render.mjs my-video\index.html --out my-video\video.mp4 --scale 2

# Tarayıcıda canlı önizleme
node scripts\render.mjs my-video\index.html --serve
```

Ek seçenekler (hepsi `node scripts\render.mjs --help` çıktısında):

```powershell
# Render etmeden sahne sözleşmesini doğrula (WebGL, __ready, seek, sayfa hatası ya da yüklenemeyen dosya yok)
node scripts\render.mjs my-video\index.html --check

# Boyut ön ayarları: 720p, 1080p (varsayılan), 4k, vertical / reels / shorts (1080x1920), square ya da WxH;
# --width/--height yine bunu geçersiz kılar
node scripts\render.mjs my-video\index.html --out reel.mp4 --size vertical

# Tüm kareleri tek resimde gör (kontak sayfası)
node scripts\render.mjs my-video\index.html --stills 0,2,4,6 --sheet --out my-video\stills

# Sinematik hareket bulanıklığı: kare başına 8 alt kare
node scripts\render.mjs my-video\index.html --out video.mp4 --blur 8 --shutter 0.5

# Tüm çekirdekleri kullan: 4 Chrome aynı anda farklı bölümleri render eder
node scripts\render.mjs my-video\index.html --out video.mp4 --workers 4

# Saydam arka plan (WebM VP9 ya da ProRes 4444 için .mov)
node scripts\render.mjs my-video\index.html --out logo.webm --alpha --query alpha

# Müzik: videoya eklenir, ses şiddeti (rms/low/mid/high) sahnede audio(t) ile okunur
node scripts\render.mjs my-video\index.html --out video.mp4 --audio muzik.mp3
```

Three.js r170 repoya dahildir (`templates/starter/vendor/three`); başlangıç sahnesi ve örnekler internetsiz render
edilir. Sahnenin başka sitelerden indirdiği diğer her şey (yazı tipleri, modeller, CDN'den ek addon'lar) ilk render'da
`~/.cache/cinematic-3d-video` klasörüne kaydedilir; sonraki render'lar internetsiz de çalışır (`--no-cache` ile kapanır).

## Test

```powershell
node scripts\selftest.mjs     # yaklaşık 2 dakika; Node, ffmpeg ve Chrome yeterli, internet gerekmez
```

Gerçek videolar render eder ve kare sayılarını, hareket bulanıklığını, paralel worker'ları, saydam WebM'i, sesin
eklenmesini ve analiz edilen ses şiddetini, kontak sayfasını, çevrimdışı önbelleği ve hata durumlarını kontrol eder.
GitHub Actions bunu her push'ta çalıştırır ve başlangıç sahnesini de render edip karelerini (stills) çıktı olarak ekler.

## Repo içeriği

- `SKILL.md`: Claude'un izlediği talimatlar
- `.claude-plugin/marketplace.json`: Claude Code'un bu repoyu plugin olarak kurabilmesi için
- `scripts/render.mjs`: bağımlılıksız render aracı
- `scripts/selftest.mjs`: uçtan uca testler
- `templates/smoke-test.html`: araç zincirini doğrulayan test sahnesi
- `templates/starter/`: Three.js başlangıç sahnesi (parlak nesne, halkalar, parçacıklar, bloom, kamera yolu, başlık);
  `vendor/three` içinde Three.js r170 var, internet gerekmez
- `templates/blender/`: Blender şablonu (Cycles, varsa GPU)
- `references/`: sahne sözleşmesi, sinematografi rehberi, sorun giderme, Blender notları
- `examples/`: en üstteki üç örnek sahne (her birinin `preview.gif` dosyasıyla) ve `--audio` ile verilen müziğe
  göre atan audio-reactive örneği (müzik olmadan da hareket eder). Başlangıç sahnesinin `lib/`
  klasörünü kullandıkları için repo kökünden `--root .` ile render edilirler:
  `node scripts\render.mjs examples\title-reveal\index.html --root . --out baslik.mp4`
  `node scripts\render.mjs examples\audio-reactive\index.html --root . --audio muzik.mp3 --out pulse.mp4`
  Bir örneği repo dışında kullanmak için `templates/starter/` klasörünü kopyala, içindeki `index.html` yerine
  örneğinkini koy ve dosyadaki her `../../templates/starter/` ifadesini `./` yap.

## Tek paragrafta sayfa sözleşmesi

`window.seek(t)` fonksiyonunu tanımlayan (`t` saniyesindeki kareyi senkron olarak çizer), `window.__duration` değerini
veren ve `window.__ready = true` yapan her web sayfası render edilebilir; Three.js, düz WebGL, Canvas, SVG ya da GSAP
timeline fark etmez. Hareket eden her şey `t`'nin saf bir fonksiyonu olmalı. Ayrıntılar: `references/contract.md`.

## Durum

Render hattı ve animasyon yardımcıları `scripts/selftest.mjs` ile test ediliyor (CI'da da çalışır). Yükseklik en az 160 px
olmalı (daha kısa görünüm Chrome'u kilitliyor, araç bunu reddeder). `--alpha` sayfa arka planını saydam yapar; sahnenin de
opak arka plansız render etmesi gerekir. Başlangıç sahnesi bunu `--query alpha` ile (ya da `createStage({ alpha: true })`)
yapar: arka plan, zemin ve sis olmaz, bloom da kapanır (bloom arka planı yeniden opak yapıyor). Self-test başlangıç
sahnesinde köşenin saydam, kahramanın opak olduğunu doğruluyor. Başlangıç sahnesinin görünümü (pozlama, bloom, malzemeler, kamera
yolu, başlığın okunurluğu) gerçek render'lara bakılarak gözle ayarlandı (Chrome 158, NVIDIA GPU, ANGLE/D3D11). Başka
GPU'larda ya da yazılım WebGL'inde küçük farklar olabilir; önce birkaç kareye bak. Blender şablonu Blender 5.3'te çalışıyor
(NVIDIA GPU, OptiX ile Cycles; 800x450 ve 24 sample'da kare başına 4-5 sn); çıktısı aşağıda. 4.x için de yazıldı ama
orada çalıştırılmadı, CPU'ya düşme yolu da denenmedi; yeni bir makinede önce `--frames 2` ile dene.

Hareket bulanıklığı render süresini `--blur` değeri kadar katlar (sadece son render'da kullan); bulanıklık gamma
uzayında ortalanır, tipik hareketler için bu yeterlidir.

![Blender şablonunun çıktısı](templates/blender/preview.gif)

Lisans: MIT.

Bu skill işine yaradıysa repoya bir ⭐ vermen başkalarının da onu bulmasına yardım eder. Onunla bir şey mi yaptın?
Videoyu ya da GIF'i bir issue olarak paylaş; güzel render'lar örneklere eklenebilir.
