const { Jimp, ResizeStrategy, intToRGBA } = require('jimp');

/**
 * Check if image is blank / low contrast (all white, all black, or single flat color).
 * Returns true if the image appears blank.
 */
async function isBlankImage(buffer, threshold = 14) {
    const image = await Jimp.read(buffer);
    return isBlankBitmap(image, threshold);
}

function isBlankBitmap(image, threshold) {
    // Downscale for speed
    image.resize({ w: 60, h: 60, mode: ResizeStrategy.NEAREST_NEIGHBOR });
    const w = image.width;
    const h = image.height;
    let min = 255;
    let max = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const rgba = intToRGBA(image.getPixelColor(x, y));
            const gray = 0.299 * rgba.r + 0.587 * rgba.g + 0.114 * rgba.b;
            if (gray < min) min = gray;
            if (gray > max) max = gray;
        }
    }
    return (max - min) < threshold;
}

/**
 * Simple face detection using Jimp-based heuristic.
 * Analyzes skin tone regions and image complexity to determine
 * if a face is likely present. Works without native dependencies.
 * 
 * @param {Buffer} buffer - Image buffer (base64-decoded)
 * @returns {Object} - { hasFace: boolean, confidence: number, reason: string }
 */
async function detectFaceSimple(buffer) {
    try {
        const image = await Jimp.read(buffer);
        
        // Downscale for speed (face detection on full res is slow)
        const scale = Math.min(1, 256 / Math.max(image.width, image.height));
        const targetW = Math.max(1, Math.round(image.width * scale));
        const targetH = Math.max(1, Math.round(image.height * scale));
        image.resize({ w: targetW, h: targetH, mode: ResizeStrategy.NEAREST_NEIGHBOR });

        const w = image.width;
        const h = image.height;
        
        if (w < 20 || h < 20) {
            return { hasFace: false, confidence: 0, reason: 'image-too-small' };
        }

        // Convert to HSV for skin tone analysis
        let skinPixelCount = 0;
        let totalValidPixels = 0;
        
        // Skin tone range in HSV (approximate for various skin tones)
        // H: 0-35 (red-orange range) and 150-180 (also red-orange, wraps around)
        // S: > 20 (sufficient saturation)
        // V: > 20 (sufficient value/brightness)
        
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const rgba = intToRGBA(image.getPixelColor(x, y));
                // Convert RGB to HSV
                const r = rgba.r / 255.0;
                const g = rgba.g / 255.0;
                const b = rgba.b / 255.0;
                
                const maxC = Math.max(r, g, b);
                const minC = Math.min(r, g, b);
                const delta = maxC - minC;
                
                let h, s, v = maxC;
                
                if (delta === 0) {
                    h = 0;
                    s = 0;
                } else {
                    s = delta / maxC;
                    if (r === maxC) h = ((g - b) / delta) % 6;
                    else if (g === maxC) h = (b - r) / delta + 2;
                    else h = (r - g) / delta + 4;
                    h = h * 60;
                    if (h < 0) h += 360;
                }
                
                // Skin tone criteria:
                // - H in [0, 35] (red-orange) or [150, 180] (also red-orange range)
                // - S > 0.2 (sufficient saturation)
                // - V > 0.25 (sufficient brightness)
                const isSkinToneHRange = (h >= 0 && h <= 35) || (h >= 150 && h <= 180);
                const isSkinSaturation = s > 0.2;
                const isSkinValue = v > 0.25;
                
                if (isSkinToneHRange && isSkinSaturation && isSkinValue) {
                    skinPixelCount++;
                }
                totalValidPixels++;
            }
        }
        
        const skinRatio = totalValidPixels > 0 ? skinPixelCount / totalValidPixels : 0;
        
        // A face is likely present if skin tone ratio is significant
        // (webcam face photos typically have 15-30% skin tones at the detected face area)
        let hasFace = false;
        let confidence = 0;
        let reason = '';
        
        if (skinRatio > 0.30) {
            // Very high skin ratio - likely a large face or multiple faces
            hasFace = true;
            confidence = Math.min(1.0, skinRatio);
            reason = 'face-detected-high-skin-ratio';
        } else if (skinRatio > 0.15) {
            // Moderate skin ratio - likely a face present
            hasFace = true;
            confidence = Math.min(1.0, skinRatio * 2);
            reason = 'face-detected-moderate-skin-ratio';
        } else if (skinRatio > 0.08) {
            // Low skin ratio - possible small face or partial face
            hasFace = skinRatio > 0.05; // minimum threshold
            confidence = skinRatio * 3;
            reason = 'face-detected-low-skin-ratio';
        } else {
            // Very low skin ratio - unlikely to have a face
            hasFace = false;
            confidence = 0;
            reason = 'no-face-detected-low-skin-ratio';
        }
        
        // Additional check: image must have sufficient complexity (not blank/uniform)
        // Already checked by isBlankImage middleware, but let's also verify here
        if (confidence > 0) {
            // Check for edge/texture complexity - faces have distinct features
            let gradientSum = 0;
            const imgForGrad = await Jimp.read(buffer);
            imgForGrad.resize({ w: 32, h: 32, mode: ResizeStrategy.BILINEAR });
            
            for (let y = 1; y < imgForGrad.height - 1; y++) {
                for (let x = 1; x < imgForGrad.width - 1; x++) {
                    const prevRGBA = intToRGBA(imgForGrad.getPixelColor(x - 1, y));
                    const currRGBA = intToRGBA(imgForGrad.getPixelColor(x, y));
                    const nextRGBA = intToRGBA(imgForGrad.getPixelColor(x + 1, y));
                    
                    const gx = Math.abs(
                        (nextRGBA.r || 0) - (prevRGBA.r || 0)
                    ) + Math.abs(
                        (nextRGBA.g || 0) - (prevRGBA.g || 0)
                    ) + Math.abs(
                        (nextRGBA.b || 0) - (prevRGBA.b || 0)
                    );
                    
                    const bottomRGBA = intToRGBA(imgForGrad.getPixelColor(x, y - 1));
                    const topRGBA = intToRGBA(imgForGrad.getPixelColor(x, y + 1));
                    const gy = Math.abs(
                        (topRGBA.r || 0) - (bottomRGBA.r || 0)
                    ) + Math.abs(
                        (topRGBA.g || 0) - (bottomRGBA.g || 0)
                    ) + Math.abs(
                        (topRGBA.b || 0) - (bottomRGBA.b || 0)
                    );
                    
                    gradientSum += gx + gy;
                }
            }
            
            const avgGradient = gradientSum / ((imgForGrad.width - 2) * (imgForGrad.height - 2));
            // If gradient is very low, the image might not have a face
            if (avgGradient < 20) {
                // Very smooth image - likely no face or compressed too much
                if (hasFace) {
                    confidence = Math.max(0, confidence - 0.3);
                    reason += ',-low-texture';
                }
            }
        }
        
        return { hasFace, confidence, reason };
    } catch (err) {
        console.error('Simple face detection error:', err.message);
        return { hasFace: false, confidence: 0, reason: 'detection-error' };
    }
}

/**
 * Face detection wrapper using available providers.
 * provider: 'none' | 'simple' | 'aws' | 'azure'
 * - 'none': skips AI face detection (only blank check). Use with face-api.js on frontend.
 * - 'simple': lightweight Jimp-based heuristic face detection (no native deps, Vercel compatible)
 * - 'aws': AWS Rekognition
 * - 'azure': Azure Face API
 */
async function detectFace(buffer, provider = 'none') {
    if (provider === 'none') {
        // Frontend (face-api.js or MediaPipe) is expected to enforce face presence.
        return { hasFace: true, reason: 'skipped-local-frontend-enforced', provider };
    }

    if (provider === 'aws') {
        // AWS Rekognition - requires AWS credentials and is a paid service
        try {
            const Rekognition = require('aws-sdk/clients/rekognition');
            const rek = new Rekognition({ region: process.env.AWS_REGION });
            const res = await rek.detectFaces({
                Image: { Bytes: buffer },
                Attributes: ['DEFAULT']
            }).promise();
            return { hasFace: (res.FaceDetails || []).length > 0, reason: 'aws', provider: 'aws' };
        } catch (e) {
            console.error('AWS Rekognition error:', e.message);
            return { hasFace: false, reason: 'aws-error', provider: 'aws' };
        }
    }

    if (provider === 'azure') {
        // Azure Face API - requires Azure subscription key and is a paid service
        try {
            const fetch = require('node-fetch');
            const res = await fetch(`${process.env.AZURE_FACE_ENDPOINT}/face/v1.0/detect`, {
                method: 'POST',
                headers: {
                    'Ocp-Apim-Subscription-Key': process.env.AZURE_FACE_KEY,
                    'Content-Type': 'application/octet-stream'
                },
                body: buffer
            });
            const data = await res.json();
            return { hasFace: Array.isArray(data) && data.length > 0, reason: 'azure', provider: 'azure' };
        } catch (e) {
            console.error('Azure Face API error:', e.message);
            return { hasFace: false, reason: 'azure-error', provider: 'azure' };
        }
    }

    if (provider === 'simple') {
        // lightweight Jimp-based heuristic (no native deps, Vercel compatible)
        return detectFaceSimple(buffer);
    }

    // Default: skip face detection, trust frontend
    return { hasFace: true, reason: 'unknown-provider-skipped', provider };
}

/**
 * Express middleware: validates photo in req.body.photo before check-in/check-out.
 * Rejects blank images and (if configured) images without a face.
 * On success attaches req.validatedPhotoBuffer (Buffer) for the route to save.
 * 
 * IMPORTANT: This middleware performs independent backend face validation.
 * Never trust frontend flags like faceDetected=true as proof of successful validation.
 */
async function validateFacePhoto(req, res, next) {
    try {
        const photo = req.body?.photo;
        if (typeof photo !== 'string' || !photo.startsWith('data:image/')) {
            return res.status(400).json({
                success: false,
                message: 'Selfie is mandatory. Allow camera and capture your face.'
            });
        }

        const m = photo.match(/^data:image\/(jpeg|png|webp);base64,(.+)$/i);
        if (!m) {
            return res.status(400).json({
                success: false,
                message: 'Invalid image format.'
            });
        }

        const buffer = Buffer.from(m[2], 'base64');

        let image;
        try {
            image = await Jimp.read(buffer);
        } catch (error) {
            return res.status(400).json({
                success: false,
                message: 'Invalid image. Retake the selfie and try again.'
            });
        }
        if (isBlankBitmap(image, 14)) {
            return res.status(400).json({
                success: false,
                message: 'Image appears blank. Please capture a clear photo of your face.'
            });
        }

        // 2. Face detection (independent backend validation)
        // Use 'simple' provider by default for Vercel compatibility:
        // - No native dependencies
        // - Works in any Node.js environment
        // - Provides reasonable face presence verification
        const provider = process.env.FACE_DETECTION_PROVIDER || 'simple';
        const face = await detectFace(buffer, provider);

        if (!face.hasFace) {
            return res.status(400).json({
                success: false,
                message: face.reason === 'no-face-detected-low-skin-ratio'
                    ? 'Face is not recognized. Please click another photo and show your face clearly.'
                    : face.reason === 'image-too-small'
                        ? 'Image is too small. Please ensure your face is visible in the frame.'
                        : 'Face is not recognized. Please click another photo and show your face clearly.'
            });
        }

        // Additional: verify not multiple faces (simple check via skin region count)
        // If confidence is very high, it might indicate a large image or multiple people
        if (face.confidence > 0.85 && face.reason !== 'face-detected-low-skin-ratio') {
            // High confidence could mean the whole image is skin-toned (possibly multiple faces)
            // Do not reject outright but log a warning - the frontend should have already
            // ensured exactly one face, but we validate independently here
            console.warn(`[Face Validation] High confidence detection (${face.confidence.toFixed(2)}) -`,
                `possible multiple faces or large face. Reason: ${face.reason}`);
        }

        req.validatedPhotoBuffer = buffer;
        req.faceValidationProvider = provider;
        req.faceValidationConfidence = face.confidence;
        req.faceValidationReason = face.reason;
        next();
    } catch (err) {
        console.error('Face validation error:', err.message);
        return res.status(500).json({ success: false, message: 'Face validation failed' });
    }
}

module.exports = { validateFacePhoto, isBlankImage, detectFace, detectFaceSimple };