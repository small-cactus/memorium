import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, useMotionValue, useMotionTemplate, animate, useTransform } from 'framer-motion';

const layers = [
    { blur: 0.5 },
    { blur: 1 },
    { blur: 3 },
    { blur: 7 },
    { blur: 16 },
    { blur: 32 },
    { blur: 64 },
    { blur: 128 },
];

const STEP_SIZE = 60; // Size of each gradient step in pixels

const MemoriumTitle = ({
    hasStarted,
    autoPlay = true,
    initialRadius = -400,
    usePortal = true,
    zIndex = 9999,
    onAnimationComplete,
    anchorRef = null,          // Optional external element to center the clear window on
    showTitle = true           // Allow rendering only the blur field without the Memorium wordmark
}) => {
    // r controls the "clearing radius" in PIXELS.
    // Start negative enough to cover the max offset
    const r = useMotionValue(initialRadius);
    const containerOpacity = useMotionValue(1); // Control opacity of the whole blur portal
    const [isFinished, setIsFinished] = useState(false);
    const [showFailsafe, setShowFailsafe] = useState(true); // Control failsafe presence
    const textRef = useRef(null);
    const [rect, setRect] = useState(null);

    useEffect(() => {
        if (!hasStarted) {
            r.set(initialRadius);
            containerOpacity.set(1);
            setIsFinished(false);
            setShowFailsafe(true);

            // If not auto-playing, we just stay in the initial state (blurred/clearing depending on radius)
            // But we typically want the Failsafe to fade out if valid
            if (!autoPlay) {
                const failsafeTimer = setTimeout(() => setShowFailsafe(false), 500);
                return () => clearTimeout(failsafeTimer);
            }

            const updateRect = () => {
                const targetEl = anchorRef?.current || textRef.current;
                if (targetEl) {
                    const bbox = targetEl.getBoundingClientRect();
                    setRect(bbox);
                }
            };

            updateRect();
            window.addEventListener('resize', updateRect);
            // Determine max radius needed to clear screen (hypotenuse / 2) to reach corners
            // We want the 'slow end' of the easing to happen ON SCREEN, not miles off screen.
            const diag = Math.hypot(window.innerWidth, window.innerHeight);
            const maxDist = (diag / 2) + 50; // Exact corner + small buffer

            // Animate Radius
            // Start fast, end very slow (Expo-like curve)
            // Duration increased to 4s (2x faster than previous 8s)
            const radiusAnim = animate(r, maxDist, {
                duration: 20.0,
                ease: [0.05, 0.9, 0.2, 1],
                delay: 0.2
            });
            // Remove failsafe after its fade out (0.75s)
            const failsafeTimer = setTimeout(() => {
                setShowFailsafe(false);
            }, 0);

            // Animate Opacity:
            // Start fading at 2.5s. Over 1.5s.
            const opacityAnim = animate(containerOpacity, 0, { duration: 1.5, ease: "linear", delay: 10 });

            Promise.all([radiusAnim.then(), opacityAnim.then()]).then(() => {
                setIsFinished(true);
                if (onAnimationComplete) onAnimationComplete();
            });

            return () => {
                window.removeEventListener('resize', updateRect);
                clearTimeout(failsafeTimer);
                radiusAnim.stop();
                opacityAnim.stop();
            };
        }
    }, [hasStarted, r, containerOpacity, autoPlay, initialRadius, onAnimationComplete, anchorRef]);

    /* Default to screen center if rect not yet measured to prevent FOUC (Flash of Unblurred Content) */
    const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const cy = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;

    const blurContent = (
        <motion.div style={{
            position: usePortal ? 'fixed' : 'absolute',
            inset: 0, // FULLSCREEN
            zIndex: zIndex,
            pointerEvents: 'none',
            opacity: containerOpacity
        }}>
            {/* Failsafe Cover: Instant Blur to hide any start-state artifacts */}
            {showFailsafe && (
                <motion.div
                    initial={{ opacity: 1 }}
                    animate={{ opacity: 0 }}
                    transition={{ duration: 1.5, ease: "easeIn" }}
                    style={{
                        position: 'absolute',
                        inset: 0,
                        backdropFilter: 'blur(40px)',
                        WebkitBackdropFilter: 'blur(40px)',
                        zIndex: 200,
                        pointerEvents: 'none'
                    }}
                />
            )}

            {layers.map((layer, i) => (
                <BlurLayer
                    key={i}
                    blur={layer.blur}
                    offset={i * STEP_SIZE}
                    width={STEP_SIZE}
                    r={r}
                    cx={cx}
                    cy={cy}
                    containerOpacity={containerOpacity}
                />
            ))}
        </motion.div>
    );

    return (
        <>
            {showTitle && (
                <div
                    ref={textRef}
                    style={{ position: 'relative', display: 'inline-block' }}
                >
                    <h1 style={{
                        fontSize: '4rem', fontWeight: 200, margin: 0, letterSpacing: '-3px',
                        background: 'linear-gradient(to right, #fff, #a78bfa)',
                        WebkitBackgroundClip: 'text',
                        WebkitTextFillColor: 'transparent',
                        position: 'relative',
                        zIndex: 0,
                        textShadow: 'none'
                    }}>
                        Memorium
                    </h1>
                </div>
            )}

            {!isFinished && (usePortal ? createPortal(blurContent, document.body) : blurContent)}
        </>
    );
};

const BlurLayer = ({ blur, offset, width, r, cx, cy, containerOpacity }) => {
    // Mask: Transparent (Hole) -> Black (Visible Blur)
    // Hole Radius = r + offset
    // Transition Width = width (feather) matches the step to the next layer

    // We want the layer to start fading in immediately where the previous one finished.
    // So transparency ends at (r + offset) and fully black at (r + offset + width).
    const maskImage = useMotionTemplate`radial-gradient(circle at ${cx}px ${cy}px, transparent calc(${r}px + ${offset}px), black calc(${r}px + ${offset}px + ${width}px))`;
    // Tie blur strength and visibility to the shared opacity so the global blur
    // fully disappears as soon as the fade completes.
    const animatedBlur = useTransform(containerOpacity, (latest) => `blur(${blur * latest}px)`);
    const visibility = useTransform(containerOpacity, (latest) => (latest <= 0.02 ? 'hidden' : 'visible'));

    return (
        <motion.div
            style={{
                position: 'absolute',
                inset: 0,
                backdropFilter: animatedBlur,
                WebkitBackdropFilter: animatedBlur,
                maskImage,
                WebkitMaskImage: maskImage,
                visibility
            }}
        />
    );
};

export default MemoriumTitle;
