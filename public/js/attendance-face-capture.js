(() => {
    let detectorPromise;
    let pendingDetection = Promise.resolve();

    function getDetector() {
        if (!detectorPromise) {
            detectorPromise = (async () => {
                const model = window.faceDetection.SupportedModels.MediaPipeFaceDetector;
                return window.faceDetection.createDetector(model, {
                    runtime: 'tfjs',
                    modelType: 'full',
                    maxFaces: 5
                });
            })().catch(error => {
                detectorPromise = null;
                throw error;
            });
        }
        return detectorPromise;
    }

    function detect(image, options) {
        const result = pendingDetection.then(async () => {
            const detector = await getDetector();
            return detector.estimateFaces(image, options);
        });
        pendingDetection = result.catch(() => {});
        return result;
    }

    function drawFrames(canvas, faces) {
        const ctx = canvas.getContext('2d');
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
        let timer;
        let previousCount;

        async function update() {
            if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
                try {
                    const faces = await detect(video, { flipHorizontal: mirror });
                    if (!active) return;
                    overlay.width = video.videoWidth;
                    overlay.height = video.videoHeight;
                    drawFrames(overlay, faces);
                    if (previousCount !== faces.length) {
                        previousCount = faces.length;
                        onFaceCount(faces.length);
                    }
                } catch (error) {
                    // Capture reports detector errors and permits a retry.
                    return;
                }
            }
            if (active) timer = setTimeout(update, 120);
        }

        update();
        return () => {
            active = false;
            clearTimeout(timer);
            overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
        };
    }

    async function capture(video, mirror = false, quality = 0.8) {
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
            return { message: 'Camera is getting ready. Try again.' };
        }

        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        const ctx = canvas.getContext('2d');
        ctx.save();
        if (mirror) {
            ctx.translate(canvas.width, 0);
            ctx.scale(-1, 1);
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        ctx.restore();

        const faces = await detect(canvas);
        const accepted = faces.length === 1;
        const photo = accepted ? canvas.toDataURL('image/jpeg', quality) : null;
        if (accepted) drawFrames(canvas, faces);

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
        if (count === 1) return 'Face is recognized.';
        if (count > 1) return 'More than 1 face recognized.';
        return 'Face is not recognized.';
    }

    window.AttendanceFaceCapture = { capture, watch, showFrame, liveMessage };
})();
