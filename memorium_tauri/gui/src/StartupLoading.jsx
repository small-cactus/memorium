import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';

const StartupLoading = ({ onReady, apiBase, onOpenDebug }) => {
    const [progress, setProgress] = useState(0);
    const [status, setStatus] = useState("Initializing...");
    const [error, setError] = useState(null);

    useEffect(() => {
        let isMounted = true;
        let unlisten = null;

        const start = async () => {
            try {
                // Dynamic imports for Tauri
                const { invoke } = await import('@tauri-apps/api/core');
                const { listen } = await import('@tauri-apps/api/event');

                // Listen for backend logs to estimate progress
                unlisten = await listen('backend-stdout', (event) => {
                    const msg = event.payload || "";
                    if (!isMounted) return;

                    // heuristic progress
                    if (msg.includes("Creating venv")) {
                        setProgress(10);
                        setStatus("Setting up environment...");
                    } else if (msg.includes("Installing requirements")) {
                        setStatus("Installing dependencies...");
                        // This step takes a while, so we might increment purely by time in a separate interval, 
                        // or just jump to 30% and wait.
                        setProgress(30);
                    } else if (msg.includes("Labels loaded")) {
                        setProgress(70);
                        setStatus("Loading AI models...");
                    } else if (msg.includes("Uvicorn running")) {
                        setProgress(90);
                        setStatus("Starting server...");
                    } else if (msg.includes("Application startup complete")) {
                        setProgress(100);
                        setStatus("Ready.");
                    }
                });

                // Start Backend
                setStatus("Launching engine...");
                await invoke('start_backend');

                // Poll for health check as the ultimate source of truth
                const healthCheck = setInterval(async () => {
                    if (!isMounted) {
                        clearInterval(healthCheck);
                        return;
                    }
                    try {
                        const statusRes = await fetch(`${apiBase || 'http://localhost:8765'}/status`);
                        if (statusRes.ok) {
                            const statusJson = await statusRes.json();
                            const hasQueue = statusJson.queue_size !== undefined && statusJson.queue_size !== null;
                            if (hasQueue) {
                                setProgress(100);
                                clearInterval(healthCheck);
                                setTimeout(() => {
                                    if (isMounted) onReady();
                                }, 500);
                            }
                        }
                    } catch (e) {
                        // ignore connection refused
                    }
                }, 1000);

            } catch (e) {
                console.error("Startup failed", e);
                if (isMounted) setError(e.toString());
            }
        };

        start();

        return () => {
            isMounted = false;
            if (unlisten) unlisten.then(f => f());
        };
    }, [onReady, apiBase]);

    return (
        <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={{
                position: 'fixed', inset: 0, background: '#000', color: 'white',
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                zIndex: 99999, fontFamily: 'var(--font-ui, sans-serif)'
            }}
        >
            <div style={{ width: 300, textAlign: 'center' }}>
                <h2 style={{
                    fontSize: '1.2rem', fontWeight: 300, marginBottom: 20,
                    color: error ? '#ef4444' : '#fff'
                }}>
                    {error ? "Startup Error" : "Memorium"}
                </h2>

                {error ? (
                    <p style={{ color: '#aaa', fontSize: '0.9rem' }}>{error}</p>
                ) : (
                    <>
                        <div style={{
                            height: 4, width: '100%', background: 'rgba(255,255,255,0.1)',
                            borderRadius: 2, overflow: 'hidden', marginBottom: 12
                        }}>
                            <motion.div
                                initial={{ width: 0 }}
                                animate={{ width: `${progress}%` }}
                                transition={{ type: 'spring', stiffness: 50, damping: 20 }}
                                style={{ height: '100%', background: '#fff' }}
                            />
                        </div>
                        <p style={{ color: '#666', fontSize: '0.85rem', margin: 0 }}>{status}</p>
                        {onOpenDebug && (
                            <button
                                onClick={onOpenDebug}
                                style={{
                                    marginTop: 14,
                                    background: 'rgba(255,255,255,0.08)',
                                    color: '#fff',
                                    border: '1px solid rgba(255,255,255,0.15)',
                                    borderRadius: 8,
                                    padding: '8px 12px',
                                    cursor: 'pointer',
                                    fontSize: '0.85rem'
                                }}
                            >
                                Open Debug Logs
                            </button>
                        )}
                    </>
                )}
            </div>
        </motion.div>
    );
};

export default StartupLoading;
