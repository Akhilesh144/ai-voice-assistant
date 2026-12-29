// Interactive 3D JARVIS Spherical AI Core (Three.js WebGL + Lightweight 2D Canvas Fallback)
(() => {
    class JarvisCore3D {
        constructor(container, fallbackCanvas, options = {}) {
            this.container = container;
            this.fallbackCanvas = fallbackCanvas;
            this.state = 'idle'; // 'idle' | 'wake' | 'listening' | 'thinking' | 'speaking'
            this.use3D = Boolean(options.use3D !== false && window.THREE && this._hasWebGL());
            this.energy = 0;
            this.smoothEnergy = 0;
            this.hovering = false;
            this.pointer = { x: 0, y: 0 };
            this.pulseBoost = 0;
            this.raf = null;
            this.freqProvider = options.freqProvider || (() => null);

            if (this.use3D) {
                this._initThree();
            } else {
                this._initFallback();
            }
            this._bindPointer();
            this._loop();
        }

        _hasWebGL() {
            try {
                const c = document.createElement('canvas');
                return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
            } catch {
                return false;
            }
        }

        _initThree() {
            const THREE = window.THREE;
            this.container.classList.remove('hidden');
            this.fallbackCanvas?.classList.add('hidden');

            const w = this.container.clientWidth || 320;
            const h = this.container.clientHeight || 320;

            this.scene = new THREE.Scene();
            this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 100);
            this.camera.position.z = 5.4;

            this.isLowPerf = Boolean(
                window.innerWidth <= 768 ||
                (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
                /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '')
            );
            this._lastRender = 0;
            this._minFrameMs = this.isLowPerf ? 33 : 0; // ~30fps on mobile to save battery & CPU

            this.renderer = new THREE.WebGLRenderer({
                alpha: true,
                antialias: !this.isLowPerf,
                powerPreference: this.isLowPerf ? 'low-power' : 'high-performance',
            });
            this.renderer.setPixelRatio(this.isLowPerf ? 1 : Math.min(window.devicePixelRatio || 1, 2));
            this.renderer.setSize(w, h);
            this.container.innerHTML = '';
            this.container.appendChild(this.renderer.domElement);

            this.root = new THREE.Group();
            this.scene.add(this.root);

            // Dynamic Lighting (Electric Cyan + Silver + Deep Navy)
            this.scene.add(new THREE.AmbientLight(0x94a3b8, 0.65));
            const keyLight = new THREE.PointLight(0x22d3ee, 2.2, 20);
            keyLight.position.set(3, 3, 4);
            this.scene.add(keyLight);
            const rimLight = new THREE.PointLight(0xcbd5e1, 1.4, 20);
            rimLight.position.set(-4, -2, 3);
            this.scene.add(rimLight);
            this.keyLight = keyLight;

            // 1. Matte-Metallic Inner Core Sphere
            const coreGeo = new THREE.IcosahedronGeometry(0.92, 3);
            this.coreBasePos = Float32Array.from(coreGeo.attributes.position.array);
            this.coreMat = new THREE.MeshStandardMaterial({
                color: 0x0b1628,
                emissive: 0x0ea5e9,
                emissiveIntensity: 0.45,
                metalness: 0.85,
                roughness: 0.25,
                flatShading: true,
            });
            this.coreMesh = new THREE.Mesh(coreGeo, this.coreMat);
            this.root.add(this.coreMesh);

            // 2. Holographic Wireframe Shell
            const wireGeo = new THREE.IcosahedronGeometry(1.16, 2);
            this.wireMat = new THREE.MeshBasicMaterial({
                color: 0x22d3ee,
                wireframe: true,
                transparent: true,
                opacity: 0.35,
            });
            this.wireMesh = new THREE.Mesh(wireGeo, this.wireMat);
            this.root.add(this.wireMesh);

            // 3. Three Rotating Holographic Orbital Rings
            this.rings = [];
            const ringSpecs = [
                { r: 1.48, tube: 0.014, color: 0x22d3ee, tiltX: 1.15, tiltY: 0.35, op: 0.65 },
                { r: 1.72, tube: 0.011, color: 0xc8d1dc, tiltX: -0.95, tiltY: 0.65, op: 0.42 },
                { r: 1.96, tube: 0.009, color: 0x38bdf8, tiltX: 0.45, tiltY: -1.1, op: 0.32 },
            ];
            ringSpecs.forEach(spec => {
                const g = new THREE.TorusGeometry(spec.r, spec.tube, 12, 96);
                const m = new THREE.MeshBasicMaterial({ color: spec.color, transparent: true, opacity: spec.op });
                const mesh = new THREE.Mesh(g, m);
                mesh.rotation.set(spec.tiltX, spec.tiltY, 0);
                this.root.add(mesh);
                this.rings.push(mesh);
            });

            // 4. 3D Circular Frequency-Reactive Waveform Ring
            const waveCount = this.isLowPerf ? 36 : 72;
            const wavePos = new Float32Array(waveCount * 3);
            const waveGeo = new THREE.BufferGeometry();
            waveGeo.setAttribute('position', new THREE.BufferAttribute(wavePos, 3));
            this.waveCount = waveCount;
            this.waveMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.85 });
            this.waveLine = new THREE.LineLoop(waveGeo, this.waveMat);
            this.root.add(this.waveLine);

            // 5. Glowing Particle Cloud (scaled for mobile GPU/battery)
            const pCount = this.isLowPerf ? 90 : 260;
            const pPos = new Float32Array(pCount * 3);
            for (let i = 0; i < pCount; i++) {
                const theta = Math.random() * Math.PI * 2;
                const phi = Math.acos(2 * Math.random() - 1);
                const rad = 1.55 + Math.random() * 1.15;
                pPos[i * 3] = rad * Math.sin(phi) * Math.cos(theta);
                pPos[i * 3 + 1] = rad * Math.sin(phi) * Math.sin(theta);
                pPos[i * 3 + 2] = rad * Math.cos(phi);
            }
            const pGeo = new THREE.BufferGeometry();
            pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
            this.partMat = new THREE.PointsMaterial({
                color: 0x7dd3fc,
                size: 0.036,
                transparent: true,
                opacity: 0.65,
            });
            this.particles = new THREE.Points(pGeo, this.partMat);
            this.root.add(this.particles);

            this._resizeObserver = new ResizeObserver(() => this._onResize());
            this._resizeObserver.observe(this.container);
        }

        _initFallback() {
            this.container.classList.add('hidden');
            this.fallbackCanvas?.classList.remove('hidden');
        }

        _onResize() {
            if (!this.renderer || !this.container) return;
            const w = this.container.clientWidth || 320;
            const h = this.container.clientHeight || 320;
            this.camera.aspect = w / h;
            this.camera.updateProjectionMatrix();
            this.renderer.setSize(w, h);
        }

        _bindPointer() {
            const target = this.use3D ? this.container : this.fallbackCanvas;
            if (!target) return;
            target.addEventListener('pointerenter', () => { this.hovering = true; });
            target.addEventListener('pointerleave', () => { this.hovering = false; this.pointer = { x: 0, y: 0 }; });
            target.addEventListener('pointermove', e => {
                const rect = target.getBoundingClientRect();
                this.pointer.x = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
                this.pointer.y = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
            });
        }

        setState(newState) {
            if (this.state !== newState) {
                this.state = newState;
                this.pulseBoost = 0.35;
            }
        }

        triggerPulse() {
            this.pulseBoost = 0.5;
        }

        setMode(use3D) {
            const want3D = Boolean(use3D && window.THREE && this._hasWebGL());
            if (want3D === this.use3D) return;
            this.destroy(false);
            this.use3D = want3D;
            if (this.use3D) this._initThree();
            else this._initFallback();
            this._loop();
        }

        _sampleAudio() {
            const freq = this.freqProvider();
            if (!freq || !freq.length) return { avg: 0, data: null };
            let sum = 0;
            const len = Math.min(freq.length, 48);
            for (let i = 0; i < len; i++) sum += freq[i];
            return { avg: sum / (len * 255), data: freq };
        }

        _loop() {
            const tick = (now) => {
                if (!this._minFrameMs || (now - this._lastRender >= this._minFrameMs)) {
                    this._lastRender = now;
                    const t = now * 0.001;
                    const { avg, data } = this._sampleAudio();
                    this.smoothEnergy += (avg - this.smoothEnergy) * 0.22;
                    this.pulseBoost *= 0.92;

                    if (this.use3D) this._renderThree(t, this.smoothEnergy, data);
                    else this._renderFallback(t, this.smoothEnergy, data);
                }
                this.raf = requestAnimationFrame(tick);
            };
            this.raf = requestAnimationFrame(tick);
        }

        _renderThree(t, energy, freq) {
            const s = this.state;
            // Target colors & speeds per state
            let hex = 0x22d3ee; // Electric Cyan
            let rotSpeed = 0.25;
            let ringSpeed = 0.35;
            let partSpeed = 0.14;
            let waveAmp = 0.05;
            let emissive = 0.4;

            if (s === 'wake') {
                hex = 0x10b981; rotSpeed = 0.32; ringSpeed = 0.45; emissive = 0.55; waveAmp = 0.08;
            } else if (s === 'listening') {
                hex = 0x22d3ee; rotSpeed = 0.65; ringSpeed = 1.1; partSpeed = 0.45; emissive = 0.75 + energy * 0.8; waveAmp = 0.18 + energy * 0.55;
            } else if (s === 'thinking') {
                hex = 0x93c5fd; rotSpeed = 1.35; ringSpeed = 2.1; partSpeed = 1.25; emissive = 0.85; waveAmp = 0.14;
            } else if (s === 'speaking') {
                hex = 0x38bdf8; rotSpeed = 0.55; ringSpeed = 0.9 + energy * 1.4; partSpeed = 0.38; emissive = 0.65 + energy * 1.2; waveAmp = 0.12 + energy * 0.75;
            }

            this.wireMat.color.setHex(hex);
            this.coreMat.emissive.setHex(hex);
            this.waveMat.color.setHex(hex);
            this.keyLight.color.setHex(hex);
            this.coreMat.emissiveIntensity += (emissive - this.coreMat.emissiveIntensity) * 0.15;

            // Core rotation + hover tilt + audio scale
            const targetScale = 1 + this.pulseBoost * 0.15 + (s === 'listening' || s === 'speaking' ? energy * 0.24 : Math.sin(t * 1.6) * 0.02);
            this.root.scale.setScalar(this.root.scale.x + (targetScale - this.root.scale.x) * 0.2);

            this.coreMesh.rotation.y += rotSpeed * 0.014;
            this.coreMesh.rotation.x += rotSpeed * 0.007;
            this.wireMesh.rotation.y -= rotSpeed * 0.01;

            const tx = this.hovering ? this.pointer.y * 0.28 : Math.sin(t * 0.5) * 0.06;
            const ty = this.hovering ? this.pointer.x * 0.32 : Math.cos(t * 0.4) * 0.06;
            this.root.rotation.x += (tx - this.root.rotation.x) * 0.08;
            this.root.rotation.y += (ty - this.root.rotation.y) * 0.08;

            // Rings
            this.rings[0].rotation.z += ringSpeed * 0.012;
            this.rings[1].rotation.z -= ringSpeed * 0.016;
            this.rings[2].rotation.x += ringSpeed * 0.009;
            if (s === 'thinking') {
                this.rings[0].rotation.y += 0.022;
                this.rings[1].rotation.x += 0.018;
            }

            // Particles
            this.particles.rotation.y += partSpeed * 0.012;
            this.particles.rotation.z += partSpeed * 0.005;

            // 3D circular frequency waveform
            const attr = this.waveLine.geometry.attributes.position;
            for (let i = 0; i < this.waveCount; i++) {
                const angle = (i / this.waveCount) * Math.PI * 2;
                const bin = freq ? freq[i % freq.length] / 255 : (0.15 + Math.abs(Math.sin(t * 3.2 + i * 0.35)) * 0.35);
                const r = 1.42 + bin * waveAmp;
                attr.array[i * 3] = Math.cos(angle) * r;
                attr.array[i * 3 + 1] = Math.sin(angle) * r;
                attr.array[i * 3 + 2] = Math.sin(angle * 3 + t * 2.5) * waveAmp * 0.45;
            }
            attr.needsUpdate = true;

            this.renderer.render(this.scene, this.camera);
        }

        _renderFallback(t, energy, freq) {
            const c = this.fallbackCanvas;
            if (!c) return;
            const ctx = c.getContext('2d');
            const w = c.width, h = c.height, cx = w / 2, cy = h / 2;
            ctx.clearRect(0, 0, w, h);

            const s = this.state;
            const color = s === 'wake' ? '#10b981' : (s === 'thinking' ? '#93c5fd' : '#22d3ee');
            const baseR = Math.min(w, h) * 0.25;
            const pulseR = baseR * (1 + energy * 0.28 + Math.sin(t * 2) * 0.03);

            // Outer holographic rings
            ctx.strokeStyle = color;
            ctx.globalAlpha = 0.25;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(cx, cy, baseR * 1.45, t * 0.7, t * 0.7 + Math.PI * 1.4);
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(cx, cy, baseR * 1.25, -t * 0.9, -t * 0.9 + Math.PI * 1.2);
            ctx.stroke();

            // Reactive radial waveform
            ctx.globalAlpha = 0.85;
            ctx.beginPath();
            const steps = 48;
            for (let i = 0; i <= steps; i++) {
                const a = (i / steps) * Math.PI * 2;
                const val = freq ? freq[i % freq.length] / 255 : Math.abs(Math.sin(t * 3 + i * 0.4)) * 0.3;
                const r = pulseR + val * (s === 'listening' || s === 'speaking' ? 28 : 6);
                const x = cx + Math.cos(a) * r;
                const y = cy + Math.sin(a) * r;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.closePath();
            ctx.stroke();

            // Inner metallic core
            const grad = ctx.createRadialGradient(cx - 8, cy - 8, 4, cx, cy, pulseR * 0.75);
            grad.addColorStop(0, '#38bdf8');
            grad.addColorStop(0.5, '#0b1628');
            grad.addColorStop(1, '#06080c');
            ctx.globalAlpha = 0.95;
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(cx, cy, pulseR * 0.72, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
        }

        destroy(stopLoop = true) {
            if (stopLoop && this.raf) cancelAnimationFrame(this.raf);
            if (this._resizeObserver) { this._resizeObserver.disconnect(); this._resizeObserver = null; }
            if (this.renderer) {
                this.renderer.dispose();
                this.renderer = null;
            }
            if (this.container) this.container.innerHTML = '';
        }
    }

    window.JarvisCore3D = JarvisCore3D;
})();
