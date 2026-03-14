import React, { useState, useEffect, useRef, useCallback } from 'react';
// eslint-disable-next-line no-unused-vars
import { motion, AnimatePresence } from 'framer-motion';
import MemoriumTitle from './MemoriumTitle'; // Reusing progressive blur

// Icons
const CheckIcon = () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12"></polyline>
    </svg>
);

const ArrowRightIcon = () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="5" y1="12" x2="19" y2="12"></line>
        <polyline points="12 5 19 12 12 19"></polyline>
    </svg>
);

const ShieldIcon = () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
    </svg>
);

// Individual Permission Icons
const ScreenIcon = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>
);
const MicIcon = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>
);
const AccessibilityIcon = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
);
const InputIcon = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
);


const Onboarding = ({ initialState, onComplete, backendReady, onStateChange }) => {
    const initialStep = (() => {
        if (initialState?.is_complete) return 'completion';
        if (initialState?.has_granted_permissions) return 'completion';
        if (initialState?.has_seen_welcome && initialState?.last_step === 'welcome') return 'permissions';
        if (initialState?.last_step && initialState.last_step !== 'welcome') return initialState.last_step;
        return initialState?.last_step || (initialState?.has_seen_welcome ? 'permissions' : 'welcome');
    })();

    const [step, setStep] = useState(initialStep);

    // Permission State
    const [perms, setPerms] = useState({
        screen: false,
        accessibility: false,
        input: false
    });
    const [checking, setChecking] = useState(false);
    const checkingRef = useRef(false);
    const followUpRef = useRef(null);
    const permsRef = useRef(perms);
    const stepRef = useRef(step);
    useEffect(() => { permsRef.current = perms; }, [perms]);
    useEffect(() => { stepRef.current = step; }, [step]);

    // Auto-save state helper (stable)
    const saveStateRef = useRef(null);
    const stateRef = useRef({
        has_seen_welcome: !!initialState?.has_seen_welcome,
        has_granted_permissions: !!initialState?.has_granted_permissions,
        is_complete: !!initialState?.is_complete,
        last_step: initialState?.last_step || 'welcome',
        build_number: initialState?.build_number || '0.0.0'
    });
    useEffect(() => {
        stateRef.current = {
            ...stateRef.current,
            ...initialState,
            has_seen_welcome: !!initialState?.has_seen_welcome,
            has_granted_permissions: !!initialState?.has_granted_permissions,
            is_complete: !!initialState?.is_complete,
            last_step: initialState?.last_step || stateRef.current.last_step,
            build_number: initialState?.build_number || stateRef.current.build_number || '0.0.0'
        };
    }, [initialState]);
    useEffect(() => {
        saveStateRef.current = async (newState) => {
            try {
                const { invoke } = await import('@tauri-apps/api/core');
                const mergedState = {
                    ...stateRef.current,
                    ...newState,
                    has_seen_welcome: newState.has_seen_welcome ?? (stateRef.current.has_seen_welcome || stepRef.current !== 'welcome'),
                    has_granted_permissions: newState.has_granted_permissions !== undefined ? newState.has_granted_permissions : Object.values(permsRef.current).every(Boolean),
                    last_step: newState.last_step || stepRef.current,
                    build_number: stateRef.current.build_number || initialState?.build_number || '0.0.0'
                };
                stateRef.current = mergedState;
                onStateChange?.(mergedState);
                await invoke('save_onboarding_state', { state: mergedState });
            } catch (e) {
                console.error("Failed to save onboarding state", e);
            }
        };
    }, []);

    const handleNext = useCallback(async (nextStep, extra = {}) => {
        setStep(nextStep);
        if (saveStateRef.current) await saveStateRef.current({ last_step: nextStep, ...extra });
    }, []);

    const clearFollowUp = useCallback(() => {
        if (followUpRef.current) {
            clearTimeout(followUpRef.current);
            followUpRef.current = null;
        }
    }, []);

    const checkAllPermissions = useCallback(async (showSpinner = false) => {
        if (checkingRef.current) return;
        checkingRef.current = true;
        if (showSpinner) setChecking(true);
        console.log("[Permissions] checkAllPermissions: Checking... (spinner=" + showSpinner + ")");
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const result = await invoke('check_all_permissions');
            console.log("[Permissions] checkAllPermissions result:", result);
            setPerms({
                screen: !!result.screen,
                accessibility: !!result.accessibility,
                input: !!result.input,
            });

            if (result.screen && result.accessibility && result.input) {
                console.log("[Permissions] All permissions granted! Saving state...");
                if (saveStateRef.current) await saveStateRef.current({
                    last_step: 'permissions',
                    has_granted_permissions: true
                });
            }
        } catch (e) {
            console.error("[Permissions] Failed to check perms", e);
        } finally {
            checkingRef.current = false;
            if (showSpinner) setChecking(false);
        }
    }, []);

    const scheduleSingleFollowUp = useCallback((delayMs = 0) => {
        clearFollowUp();
        if (delayMs <= 0) return;
        followUpRef.current = setTimeout(() => {
            checkAllPermissions();
        }, delayMs);
    }, [checkAllPermissions, clearFollowUp]);

    const handleFinish = useCallback(async () => {
        if (!backendReady) return; // extra guard
        await saveStateRef.current?.({ is_complete: true, last_step: 'complete' });
        onComplete();
    }, [onComplete, backendReady]);

    const handleRequestPermission = async (permType) => {
        console.log("[Permissions] handleRequestPermission called for:", permType);
        // Optimistic update or just trigger check after small delay
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('request_permission', { permission: permType });
            console.log("[Permissions] request_permission invoke complete for:", permType);
        } catch (e) {
            console.error("[Permissions] Failed to request permission:", permType, e);
        }
        // Run an immediate check, then one follow-up a moment later
        await checkAllPermissions(false);
        scheduleSingleFollowUp(1500);
    };

    // Kick off checks when entering the permissions step and whenever window regains focus
    useEffect(() => {
        if (step === 'permissions') {
            checkAllPermissions(false);
            scheduleSingleFollowUp(1500);

            const onFocus = () => {
                scheduleSingleFollowUp(400);
            };
            window.addEventListener('focus', onFocus);

            return () => {
                window.removeEventListener('focus', onFocus);
                clearFollowUp();
            };
        }
        return () => clearFollowUp();
    }, [step, checkAllPermissions, scheduleSingleFollowUp, clearFollowUp]);

    // Auto-advance once everything is granted
    useEffect(() => {
        if (step === 'permissions' && perms.screen && perms.accessibility && perms.input) {
            handleNext('completion');
        }
    }, [perms, step, handleNext]);

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 90000,
                background: 'transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: 'var(--font-ui, sans-serif)',
                color: 'white'
            }}
        >
            <div className="aurora-bg">
                <div className="blob blob-1"></div>
                <div className="blob blob-2"></div>
                <div className="blob blob-3"></div>
            </div>
            <div style={{ width: '100%', maxWidth: 700, padding: 40, position: 'relative', zIndex: 10 }}>
                <AnimatePresence mode='wait'>
                    {step === 'welcome' && (
                        <WelcomeStep key="welcome" onNext={() => handleNext('permissions', { has_seen_welcome: true })} />
                    )}
                    {step === 'permissions' && (
                        <PermissionsStep
                            key="permissions"
                            perms={perms}
                            checking={checking}
                            onCheck={() => checkAllPermissions(true)}
                            onRequest={handleRequestPermission}
                            onNext={() => handleNext('completion')}
                        />
                    )}
                    {step === 'completion' && (
                        <CompletionStep key="completion" onFinish={handleFinish} backendReady={backendReady} />
                    )}
                </AnimatePresence>
            </div>
        </motion.div>
    );
};

import startupAudio from './assets/startup.mp3';

const WelcomeStep = ({ onNext }) => {
    const heroRef = useRef(null);

    useEffect(() => {
        let audioContext;
        let source;

        const playAudio = async () => {
            try {
                // AudioContext often avoids being listed in system "Now Playing" if not using MediaSession API
                audioContext = new (window.AudioContext || window.webkitAudioContext)();

                const response = await fetch(startupAudio);
                const arrayBuffer = await response.arrayBuffer();
                const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

                source = audioContext.createBufferSource();
                source.buffer = audioBuffer;

                const gainNode = audioContext.createGain();
                gainNode.gain.value = 0.5;

                source.connect(gainNode);
                gainNode.connect(audioContext.destination);

                source.start(0);
            } catch (e) {
                console.warn("Web Audio playback failed:", e);
            }
        };

        playAudio();

        return () => {
            try {
                if (source) source.stop();
                if (audioContext && audioContext.state !== 'closed') audioContext.close();
            } catch (err) {
                // ignore cleanup errors
            }
        };
    }, []);


    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 1.1 }}
            style={{
                position: 'fixed', inset: 0,
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                zIndex: 100
            }}
        >
            {/* Progressive blur field pulled directly from the home screen implementation */}
            <MemoriumTitle
                hasStarted={false}
                autoPlay
                initialRadius={-400}
                usePortal
                zIndex={120000}
                anchorRef={heroRef}
                showTitle={true}
            />


            {/* Content overlaid on top */}
            <motion.div
                ref={heroRef}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.8, ease: "easeOut" }}
                style={{
                    textAlign: 'center',
                    position: 'relative',
                    zIndex: 110000,
                    padding: '1rem 1.5rem',
                }}
            >
                <p style={{ fontSize: '1.25rem', color: 'rgba(255,255,255,0.88)', marginBottom: 32, lineHeight: 1.6, fontWeight: 300 }}>
                    The memory layer for your digital life.<br />
                    Search, recall, and chat with your past self.
                </p>

                <motion.button
                    whileHover={{ scale: 1.05, backgroundColor: 'rgba(255,255,255,0.15)' }}
                    whileTap={{ scale: 0.95 }}
                    onClick={onNext}
                    style={{
                        background: 'linear-gradient(135deg, #a78bfa, #3b82f6)',
                        border: 'none',
                        color: 'white',
                        padding: '16px 48px',
                        borderRadius: '30px',
                        fontSize: '1rem',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 12,
                        backdropFilter: 'blur(10px)',
                        letterSpacing: '0.5px'
                    }}
                >
                    Get Started <ArrowRightIcon />
                </motion.button>
            </motion.div>
        </motion.div>
    );
};

const PermissionsStep = ({ perms, checking, onCheck, onRequest, onNext }) => {
    const allGranted = perms.screen && perms.accessibility && perms.input;

    // Track loading state for each permission individually
    const [loadingMap, setLoadingMap] = useState({});
    const [statusMap, setStatusMap] = useState({}); // 'error' | null
    const timeoutRef = useRef({});

    const handleRowClick = async (permKey) => {
        if (loadingMap[permKey] || perms[permKey]) return;

        console.log("[Permissions] handleRowClick:", permKey);
        setLoadingMap(prev => ({ ...prev, [permKey]: true }));
        setStatusMap(prev => ({ ...prev, [permKey]: null }));

        // Trigger permission prompt; parent handles single follow-up
        try {
            await onRequest(permKey);
        } catch (e) {
            console.error("[Permissions] Request failed in RowClick", e);
        }

        // Safety timeout so UI never stays stuck
        if (timeoutRef.current[permKey]) clearTimeout(timeoutRef.current[permKey]);
        timeoutRef.current[permKey] = setTimeout(() => {
            console.log("[Permissions] Timeout reached for:", permKey);
            setLoadingMap(prev => ({ ...prev, [permKey]: false }));
            setStatusMap(prev => ({ ...prev, [permKey]: 'timeout' }));
        }, 12000);
    };

    useEffect(() => {
        const timers = Object.values(timeoutRef.current);
        return () => timers.forEach(t => clearTimeout(t));
    }, []);

    // Watch for success to clear loading immediately
    useEffect(() => {
        Object.keys(perms).forEach(key => {
            if (perms[key] && loadingMap[key]) {
                setLoadingMap(prev => ({ ...prev, [key]: false }));
                if (timeoutRef.current[key]) {
                    clearTimeout(timeoutRef.current[key]);
                    delete timeoutRef.current[key];
                }
            }
        });
    }, [perms, loadingMap]);


    return (
        <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
        >
            <h2 style={{ fontSize: '2rem', fontWeight: 300, marginBottom: 10, textAlign: 'center' }}>Permissions</h2>
            <p style={{ color: '#a1a1aa', marginBottom: 40, textAlign: 'center' }}>
                Memorium runs locally on your device<br />and needs access to see what you see.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 40 }}>
                <PermRow
                    label="Screen Recording"
                    icon={<ScreenIcon />}
                    active={perms.screen}
                    loading={loadingMap.screen}
                    error={statusMap.screen === 'timeout'}
                    desc="To capture visual history"
                    onClick={() => handleRowClick('screen')}
                />
                <PermRow
                    label="Accessibility"
                    icon={<AccessibilityIcon />}
                    active={perms.accessibility}
                    loading={loadingMap.accessibility}
                    error={statusMap.accessibility === 'timeout'}
                    desc="Needed for global shortcuts"
                    onClick={() => handleRowClick('accessibility')}
                />
                <PermRow
                    label="Input Monitoring"
                    icon={<InputIcon />}
                    active={perms.input}
                    loading={loadingMap.input}
                    error={statusMap.input === 'timeout'}
                    desc="Needed to notice clicks/keys"
                    onClick={() => handleRowClick('input')}
                />
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 20 }}>
                <button
                    onClick={onCheck}
                    disabled={checking}
                    style={{
                        background: 'transparent',
                        color: '#a78bfa',
                        border: 'none',
                        fontSize: '0.95rem',
                        cursor: 'pointer',
                        textDecoration: 'underline',
                        opacity: checking ? 0.5 : 1
                    }}
                >
                    Check Again
                </button>

                <motion.button
                    whileHover={{ scale: allGranted ? 1.05 : 1 }}
                    whileTap={{ scale: allGranted ? 0.95 : 1 }}
                    onClick={onNext}
                    disabled={!allGranted}
                    style={{
                        background: allGranted ? 'white' : 'rgba(255,255,255,0.05)',
                        color: allGranted ? 'black' : 'rgba(255,255,255,0.2)',
                        border: 'none',
                        padding: '12px 32px',
                        borderRadius: '30px',
                        fontSize: '1rem',
                        cursor: allGranted ? 'pointer' : 'not-allowed',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 10,
                        fontWeight: 500,
                        transition: 'background 0.2s'
                    }}
                >
                    Continue <ArrowRightIcon />
                </motion.button>
            </div>

            {!allGranted && (
                <div style={{ marginTop: 20, textAlign: 'center', color: 'rgba(255,255,255,0.65)', fontSize: '0.85rem' }}>
                    Click a row, accept the macOS prompt, then toggle Memorium on in the panel that opens.
                    {Object.values(statusMap).some(v => v === 'timeout') && (
                        <div style={{ color: '#fca5a5', marginTop: 8 }}>If it still doesn’t appear, add it manually with “+”.</div>
                    )}
                </div>
            )}
        </motion.div>
    );
};

const Spinner = () => (
    <motion.div
        animate={{ rotate: 360 }}
        transition={{ loop: Infinity, ease: "linear", duration: 1 }}
        style={{
            width: 20, height: 20,
            border: '2px solid rgba(255,255,255,0.2)',
            borderTop: '2px solid white',
            borderRadius: '50%'
        }}
    />
);

const PermRow = ({ label, icon, active, loading, error, desc, onClick }) => (
    <motion.div
        whileHover={{ scale: 1.02, backgroundColor: 'rgba(255,255,255,0.05)' }}
        whileTap={{ scale: 0.98 }}
        onClick={!active && !loading ? onClick : undefined}
        style={{
            background: active ? 'rgba(16, 185, 129, 0.1)' : error ? 'rgba(255,100,100,0.05)' : 'rgba(255,255,255,0.03)',
            padding: '16px 20px',
            borderRadius: 16,
            border: `1px solid ${active ? 'rgba(16, 185, 129, 0.3)' : error ? 'rgba(255,100,100,0.3)' : 'rgba(255,255,255,0.08)'}`,
            display: 'flex',
            alignItems: 'center',
            gap: 15,
            transition: 'border 0.3s ease, background 0.3s ease',
            cursor: active ? 'default' : 'pointer'
        }}
    >
        <div style={{
            color: active ? '#10b981' : error ? '#fca5a5' : '#71717a',
            display: 'flex', alignItems: 'center'
        }}>
            {icon}
        </div>
        <div style={{ flex: 1 }}>
            <h3 style={{ margin: '0 0 2px 0', fontSize: '0.95rem', fontWeight: 500, color: active ? '#fff' : error ? '#fca5a5' : '#d4d4d8' }}>
                {label} {error && <span style={{ fontSize: '0.7em', opacity: 0.8, marginLeft: 8 }}>(Not Detected)</span>}
            </h3>
            <p style={{ margin: 0, fontSize: '0.8rem', color: '#71717a' }}>{desc}</p>
        </div>
        <div>
            {active ? (
                <div style={{ color: '#10b981' }}><CheckIcon /></div>
            ) : loading ? (
                <Spinner />
            ) : (
                <div style={{ width: 24, height: 24, borderRadius: '50%', border: '2px solid rgba(255,255,255,0.2)', display: 'grid', placeItems: 'center' }}>
                    <span style={{ fontSize: '10px', color: 'rgba(255,255,255,0.5)' }}>+</span>
                </div>
            )}
        </div>
    </motion.div>
);

// --- Mini UI Demos ---

// --- Mini UI Demos (Redesigned) ---

const MiniPrivacyDemo = () => {
    return (
        <div style={{ width: '100%', height: '100%', padding: '40px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16 }}>
            {/* User Message */}
            <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.2 }}
                style={{
                    alignSelf: 'flex-end',
                    background: 'rgba(255,255,255,0.1)',
                    padding: '8px 16px',
                    borderRadius: '16px 16px 4px 16px',
                    fontSize: '0.9rem',
                    color: 'white',
                    maxWidth: '80%'
                }}
            >
                What was that hex code I liked?
            </motion.div>

            {/* Assistant Message */}
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1 }}
                style={{ alignSelf: 'flex-start', maxWidth: '90%' }}
            >
                <div style={{ display: 'flex', gap: 12 }}>
                    <div style={{
                        flex: 1,
                        background: 'transparent',
                        border: '1px solid rgba(167, 139, 250, 0.3)',
                        borderRadius: '4px 16px 16px 16px',
                        padding: '12px',
                        position: 'relative'
                    }}>
                        <div style={{ fontSize: '0.9rem', color: '#e4e4e7', marginBottom: 12, lineHeight: 1.5 }}>
                            You copied <span style={{ color: '#6366f1' }}>#6366f1</span> from Figma yesterday.
                        </div>

                        {/* Color Swatch Card */}
                        <motion.div
                            initial={{ scale: 0.9, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            transition={{ delay: 1.5, duration: 0.5 }}
                            style={{
                                background: 'rgba(255,255,255,0.05)',
                                border: '1px solid rgba(255,255,255,0.1)',
                                borderRadius: 12,
                                padding: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 16
                            }}
                        >
                            <div style={{
                                width: 48, height: 48, borderRadius: 8,
                                background: '#6366f1',
                                border: '1px solid rgba(255,255,255,0.2)'
                            }} />
                            <div>
                                <h4 style={{ margin: '0 0 2px 0', fontSize: '1rem', color: 'white', fontFamily: 'monospace' }}>#6366F1</h4>
                                <span style={{ fontSize: '0.75rem', color: '#a1a1aa' }}>Indigo / Primary</span>
                            </div>
                        </motion.div>
                    </div>
                </div>
            </motion.div>
        </div>
    );
};

const MiniRecallDemo = () => {
    return (
        <div style={{ width: '100%', height: '100%', padding: '40px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16 }}>
            {/* User Message */}
            <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.2 }}
                style={{
                    alignSelf: 'flex-end',
                    background: 'rgba(255,255,255,0.1)',
                    padding: '8px 16px',
                    borderRadius: '16px 16px 4px 16px',
                    fontSize: '0.9rem',
                    color: 'white',
                    maxWidth: '80%'
                }}
            >
                Who sent the signed contract?
            </motion.div>

            {/* Assistant Message */}
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1 }}
                style={{ alignSelf: 'flex-start', maxWidth: '100%', width: '100%' }}
            >
                <div style={{ display: 'flex', gap: 12 }}>
                    <div style={{
                        flex: 1,
                        background: 'transparent',
                        border: '1px solid rgba(167, 139, 250, 0.3)',
                        borderRadius: '4px 16px 16px 16px',
                        padding: '12px',
                        position: 'relative',
                        overflow: 'hidden'
                    }}>
                        <div style={{ fontSize: '0.9rem', color: '#e4e4e7', marginBottom: 12, lineHeight: 1.5 }}>
                            Alex emailed you <span style={{ color: '#a78bfa' }}>NDA_Final_Signed.pdf</span> this morning.
                        </div>

                        {/* File Card */}
                        <div style={{
                            marginTop: 8,
                            background: 'rgba(255,255,255,0.05)',
                            border: '1px solid rgba(255,255,255,0.08)',
                            borderRadius: 12,
                            padding: 10,
                            display: 'flex',
                            gap: 12,
                            alignItems: 'center'
                        }}>
                            <div style={{
                                width: 40, height: 40, borderRadius: 8,
                                background: '#ef4444',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                color: 'white', fontWeight: 'bold', fontSize: '0.7rem'
                            }}>PDF</div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                <div style={{ fontSize: '0.9rem', color: 'white' }}>NDA_Final_Signed.pdf</div>
                                <div style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.5)' }}>2.4 MB • Today 9:41 AM</div>
                            </div>
                        </div>
                    </div>
                </div>
            </motion.div>
        </div>
    );
};

const MiniRetrievalDemo = () => {
    return (
        <div style={{ width: '100%', height: '100%', padding: '40px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16 }}>
            {/* User Message */}
            <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.2 }}
                style={{
                    alignSelf: 'flex-end',
                    background: 'rgba(255,255,255,0.1)',
                    padding: '8px 16px',
                    borderRadius: '16px 16px 4px 16px',
                    fontSize: '0.9rem',
                    color: 'white',
                    maxWidth: '80%'
                }}
            >
                What flight did I book for Tokyo?
            </motion.div>

            {/* Assistant Message (Simulated) */}
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1 }}
                style={{ alignSelf: 'flex-start', maxWidth: '90%' }}
            >
                <div style={{ display: 'flex', gap: 12 }}>
                    <div style={{
                        flex: 1,
                        background: 'transparent',
                        border: '1px solid rgba(167, 139, 250, 0.3)',
                        borderRadius: '4px 16px 16px 16px',
                        padding: '12px',
                        position: 'relative'
                    }}>
                        <div style={{ fontSize: '0.9rem', color: '#e4e4e7', marginBottom: 12, lineHeight: 1.5 }}>
                            You are on <span style={{ color: '#a78bfa' }}>ANA Flight 105</span>. Departing Oct 14th.
                        </div>

                        {/* Result Card */}
                        <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            transition={{ delay: 1.5 }}
                            style={{
                                background: '#1e1e2e',
                                border: '1px solid rgba(255,255,255,0.1)',
                                borderRadius: 8,
                                overflow: 'hidden',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 12,
                                padding: 12
                            }}
                        >
                            <div style={{ width: 36, height: 36, borderRadius: 6, background: '#0ea5e9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem', color: 'white', fontWeight: 'bold' }}>✈️</div>
                            <div style={{ flex: 1 }}>
                                <div style={{ fontSize: '0.9rem', color: 'white', fontWeight: 600 }}>LAX → HND</div>
                                <div style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.6)' }}>Confirmation: #XJ9K2L</div>
                            </div>
                        </motion.div>
                    </div>
                </div>
            </motion.div>
        </div>
    );
};



// Simple Typewriter effect
const Typewriter = ({ text, delay = 0, speed = 50 }) => {
    const [displayed, setDisplayed] = useState('');

    useEffect(() => {
        setDisplayed('');
        const startTimeout = setTimeout(() => {
            let i = 0;
            const interval = setInterval(() => {
                setDisplayed(prev => text.slice(0, i + 1));
                i++;
                if (i >= text.length) clearInterval(interval);
            }, speed);
            return () => clearInterval(interval);
        }, delay);
        return () => clearTimeout(startTimeout);
    }, [text, delay, speed]);

    return <span>{displayed}</span>;
}

const CompletionStep = ({ onFinish, backendReady }) => {
    // Only show carousel if backend is NOT ready. 
    // Once backend is ready, we switch to the "All Set" simple view.

    // Helper to auto-advance carousel
    const [slideIndex, setSlideIndex] = useState(0);
    useEffect(() => {
        if (backendReady) return;
        const timer = setInterval(() => {
            setSlideIndex(prev => (prev + 1) % 3);
        }, 6000); // 6 seconds per slide to read/see animation
        return () => clearInterval(timer);
    }, [backendReady]);

    const slides = [
        {
            id: 'privacy',
            component: <MiniPrivacyDemo />,
            headline: "Total Recall.",
            body: "Find anything you've seen, instantly. It’s all stored locally."
        },
        {
            id: 'recall',
            component: <MiniRecallDemo />,
            headline: "Limitless Context.",
            body: "Your computer remembers the details, so you don't have to."
        },
        {
            id: 'retrieval',
            component: <MiniRetrievalDemo />,
            headline: "Just Ask.",
            body: "Talk to your past like you would a friend. No keywords needed."
        }
    ];

    if (backendReady) {
        return (
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
                    paddingTop: 40
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 40 }}>
                    <div style={{
                        width: 32, height: 32, borderRadius: '50%',
                        border: '2px solid rgba(255,255,255,0.2)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white'
                    }}>
                        <CheckIcon />
                    </div>
                    <h2 style={{ fontSize: '1.5rem', fontWeight: 600, color: 'white', letterSpacing: '-0.02em', margin: 0 }}>
                        All Set
                    </h2>
                </div>

                <motion.button
                    initial={{ scale: 0.9, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={onFinish}
                    style={{
                        background: 'white',
                        color: 'black',
                        border: 'none',
                        height: 48,
                        padding: '0 40px',
                        borderRadius: '24px',
                        fontSize: '1rem',
                        cursor: 'pointer',
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        boxShadow: '0 4px 20px rgba(0,0,0,0.2)'
                    }}
                >
                    Launch Memorium <ArrowRightIcon />
                </motion.button>
            </motion.div>
        );
    }

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%',
                height: '100%', justifyContent: 'center'
            }}
        >
            <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, ease: "easeOut" }}
                style={{ marginBottom: 40, color: 'white', fontSize: '1.25rem', fontWeight: 500, letterSpacing: '-0.01em' }}
            >
                We’re loading local AI models. In the meantime:
            </motion.div>

            {/* Carousel Container */}
            <motion.div
                initial={{ opacity: 0, filter: 'blur(10px)', scale: 0.95 }}
                animate={{ opacity: 1, filter: 'blur(0px)', scale: 1 }}
                transition={{ delay: 0.8, duration: 0.8, ease: "easeOut" }}
                style={{
                    width: 600, height: 440,
                    background: 'rgba(0,0,0,0.2)', // Lighter background
                    borderRadius: 24,
                    border: '1px solid rgba(255,255,255,0.1)', // Slightly clearer border
                    backdropFilter: 'blur(10px)', // Reduced blur for cleaner look
                    position: 'relative', overflow: 'hidden',
                    display: 'flex', flexDirection: 'column',
                    boxShadow: '0 20px 50px rgba(0,0,0,0.3)'
                }}
            >
                {/* Visual Area (Top) */}
                <div style={{ flex: 1, position: 'relative', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <AnimatePresence mode="wait">
                        <motion.div
                            key={slides[slideIndex].id}
                            initial={{ opacity: 0, x: 20 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: -20 }}
                            transition={{ duration: 0.4 }}
                            style={{ position: 'absolute', inset: 0 }}
                        >
                            {slides[slideIndex].component}
                        </motion.div>
                    </AnimatePresence>
                </div>

                {/* Text Area (Bottom) */}
                <div style={{ height: 120, padding: 32, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                    <AnimatePresence mode="wait">
                        <motion.div
                            key={slides[slideIndex].id}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -10 }}
                            transition={{ duration: 0.3 }}
                        >
                            <h3 style={{ margin: '0 0 8px 0', fontSize: '1.2rem', fontWeight: 600, color: 'white' }}>
                                {slides[slideIndex].headline}
                            </h3>
                            <p style={{ margin: 0, fontSize: '0.95rem', color: '#a1a1aa', lineHeight: 1.5 }}>
                                {slides[slideIndex].body}
                            </p>
                        </motion.div>
                    </AnimatePresence>
                </div>

                {/* Dots */}
                <div style={{ position: 'absolute', top: 24, right: 24, display: 'flex', gap: 8 }}>
                    {slides.map((_, idx) => (
                        <div key={idx} style={{
                            width: 6, height: 6, borderRadius: '50%',
                            background: idx === slideIndex ? 'white' : 'rgba(255,255,255,0.2)',
                            transition: 'background 0.3s'
                        }} />
                    ))}
                </div>
            </motion.div>

            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1.5 }}
                style={{ marginTop: 40 }}
            >
                <div
                    style={{
                        background: 'rgba(255,255,255,0.05)',
                        color: 'rgba(255,255,255,0.3)',
                        border: '1px solid rgba(255,255,255,0.05)',
                        padding: '12px 32px',
                        borderRadius: '24px',
                        fontSize: '0.9rem',
                        fontWeight: 500,
                        letterSpacing: '0.02em'
                    }}
                >
                    INITIALIZING ENGINE...
                </div>
            </motion.div>
        </motion.div>
    );
};

export default Onboarding;
