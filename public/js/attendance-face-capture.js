(() => {
    const detectors = new Map();
    let pendingDetection = Promise.resolve();

    function getDetector(modelType) {
        if (!detectors.has(modelType)) {
            const loading = (async () => {
                const model = window.faceDetection.SupportedModels.MediaPipeFaceDetector;
                return window.faceDetection.createDetector(model, {
                    runtime: 'tfjs',
                    modelType,
                    maxFaces: 5
                });
            })().catch(error => {
                detectors.delete(modelType);
                throw error;
            });
            detectors.set(modelType, loading);
        }
        return detectors.get(modelType);
    }

    function prepare() {
        return Promise.allSettled([getDetector('short'), getDetector('full')]);
    }

    function detect(image) {
        const result = pendingDetection.then(async () => {
            // Selfies are usually close to the camera. Check the wider scene
            // too so a second face farther back can still block capture.
            const shortRange = await getDetector('short');
            const nearbyFaces = await shortRange.estimateFaces(image);
            if (nearbyFaces.length > 1) return nearbyFaces;

            const fullRange = await getDetector('full');
            const widerFaces = await fullRange.estimateFaces(image);
            return widerFaces.length > nearbyFaces.length ? widerFaces : nearbyFaces;
        });
        pendingDetection = result.catch(() => {});
        return result;
    }

    function drawVideoFrame(video, canvas, mirror) {
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.save();
        if (mirror) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        ctx.restore();
    }

    function drawFrames(canvas, faces, clear = true) {
        const ctx = canvas.getContext('2d');
        if (clear) ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.strokeStyle = faces.length === 1 ? '#34d399' : '#fb7185';
        ctx.lineWidth = Math.max(3, canvas.width / 150);
        ctx.shadowColor = '#111827';
        ctx.shadowBlur = 4;

        // Centered guide when there is no detected face.
        const boxes = faces.length ? faces.map(face => face.box) : [{
            xMin: canvas.width * 0.30,
            yMin: canvas.height * 0.20,
            xMax: canvas.width * 0.70,
            yMax: canvas.height * 0.80
        }];
        ctx.setLineDash(faces.length ? [] : [10, 7]);
        for (const box of boxes) {
            const left = Math.max(3, box.xMin);
            const top = Math.max(3, box.yMin);
            const right = Math.min(canvas.width - 3, box.xMax);
            const bottom = Math.min(canvas.height - 3, box.yMax);
            if (right > left && bottom > top) {
                ctx.strokeRect(left, top, right - left, bottom - top);
            }
        }
    }

    function watch(video, overlay, onFaceCount, mirror = false) {
        let active = true;
        let started = false;
        let timer;
        let previousCount;
        let animation;
        let displayedBox;
        const frame = document.createElement('canvas');

        function updateOverlay(faces) {
            cancelAnimationFrame(animation);
            if (overlay.width !== frame.width || overlay.height !== frame.height) {
                overlay.width = frame.width;
                overlay.height = frame.height;
                displayedBox = null;
            }

            const nextBox = faces.length === 1 ? faces[0].box : null;
            if (!displayedBox || !nextBox) {
                displayedBox = nextBox;
                drawFrames(overlay, faces);
                return;
            }

            const startBox = displayedBox;
            const startedAt = performance.now();
            function animate(now) {
                const progress = Math.max(0, Math.min((now - startedAt) / 100, 1));
                const move = (start, end) => start + (end - start) * progress;
                displayedBox = {
                    xMin: move(startBox.xMin, nextBox.xMin),
                    yMin: move(startBox.yMin, nextBox.yMin),
                    xMax: move(startBox.xMax, nextBox.xMax),
                    yMax: move(startBox.yMax, nextBox.yMax)
                };
                drawFrames(overlay, [{ box: displayedBox }]);
                if (progress < 1) animation = requestAnimationFrame(animate);
            }
            animation = requestAnimationFrame(animate);
        }

        function frameReady() {
            return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
        }

        async function update() {
            if (frameReady()) {
                try {
                    drawVideoFrame(video, frame, mirror);
                    const faces = await detect(frame);
                    if (!active) return;
                    updateOverlay(faces);
                    if (previousCount !== faces.length) {
                        previousCount = faces.length;
                        onFaceCount(faces.length);
                    }
                } catch (error) {
                    if (!active) return;
                    cancelAnimationFrame(animation);
                    displayedBox = null;
                    overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
                    if (previousCount !== null) {
                        previousCount = null;
                        onFaceCount(null);
                    }
                    timer = setTimeout(update, 1000);
                    return;
                }
            }
            if (active) timer = setTimeout(update, 120);
        }

        function startWhenReady() {
            if (!active || started) return;
            clearTimeout(timer);
            if (!frameReady()) {
                timer = setTimeout(startWhenReady, 100);
                return;
            }
            started = true;
            video.removeEventListener('loadeddata', startWhenReady);
            video.removeEventListener('playing', startWhenReady);
            update();
        }

        prepare();
        video.addEventListener('loadeddata', startWhenReady);
        video.addEventListener('playing', startWhenReady);
        // Poll readiness as a fallback when a browser omits MediaStream events.
        video.play().then(startWhenReady, startWhenReady);
        startWhenReady();
        return () => {
            active = false;
            video.removeEventListener('loadeddata', startWhenReady);
            video.removeEventListener('playing', startWhenReady);
            clearTimeout(timer);
            cancelAnimationFrame(animation);
            overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
        };
    }

    async function capture(video, mirror = false, quality = 0.8) {
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
            return { message: 'Camera is getting ready. Try again.' };
        }

        const canvas = document.createElement('canvas');
        drawVideoFrame(video, canvas, mirror);

        const faces = await detect(canvas);
        const accepted = faces.length === 1;
        const photo = accepted ? canvas.toDataURL('image/jpeg', quality) : null;
        if (accepted) drawFrames(canvas, faces, false);

        const message = accepted ? 'Face is recognized.'
            : faces.length > 1 ? 'Only 1 face allowed.' : 'Face is not recognized.';
        return { photo, message, frame: accepted ? canvas : null };
    }

    function showFrame(canvas, frame) {
        canvas.width = frame.width;
        canvas.height = frame.height;
        canvas.getContext('2d').drawImage(frame, 0, 0);
        canvas.style.display = 'block';
    }

    function liveMessage(count) {
        if (count === null) return 'Face scan interrupted. Retrying…';
        if (count === 1) return 'Face is recognized.';
        if (count > 1) return 'More than 1 face recognized.';
        return 'Face is not recognized.';
    }

    window.AttendanceFaceCapture = { prepare, capture, watch, showFrame, liveMessage };
})();
