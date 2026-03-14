import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

const DebugDashboard = ({ isOpen, onClose, apiBase, bootstrapLogs = [], onRestartBackend, onResetPermissions }) => {
    const [status, setStatus] = useState(null);
    const [logs, setLogs] = useState([]);
    const [config, setConfig] = useState(null);
    const [activeTab, setActiveTab] = useState('status');

    useEffect(() => {
        if (!isOpen) return;

        // Auto-switch to logs if bootstrapping
        if (!status && bootstrapLogs.length > 0 && activeTab === 'status') {
            setActiveTab('logs');
        }

        const fetchData = async () => {
            try {
                const [statusRes, logsRes, configRes] = await Promise.all([
                    fetch(`${apiBase}/status`),
                    fetch(`${apiBase}/logs`),
                    fetch(`${apiBase}/config`)
                ]);

                if (statusRes.ok) setStatus(await statusRes.json());
                if (logsRes.ok) setLogs((await logsRes.json()).logs);
                if (configRes.ok) setConfig(await configRes.json());
            } catch (e) {
                // Backend likely offline
            }
        };

        fetchData();
        const interval = setInterval(fetchData, 2000);
        return () => clearInterval(interval);
    }, [isOpen, apiBase, status, bootstrapLogs.length]);

    const displayLogs = (status && logs.length > 0) ? logs : (bootstrapLogs.length > 0 ? bootstrapLogs : logs);

    return (
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    style={{
                        position: 'fixed',
                        inset: '40px',
                        background: 'rgba(20, 20, 20, 0.95)',
                        backdropFilter: 'blur(20px)',
                        borderRadius: '16px',
                        border: '1px solid rgba(255,255,255,0.1)',
                        zIndex: 110000,
                        display: 'flex',
                        flexDirection: 'column',
                        overflow: 'hidden',
                        boxShadow: '0 20px 50px rgba(0,0,0,0.5)'
                    }}
                >
                    {/* Header */}
                    <div style={{
                        padding: '16px 24px',
                        borderBottom: '1px solid rgba(255,255,255,0.1)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                    }}>
                        <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 500, color: '#fff' }}>
                            {status ? "Debug Dashboard" : (bootstrapLogs.length > 0 ? "Bootstrapping..." : "Backend Offline")}
                        </h2>
                        <button
                            onClick={onClose}
                            style={{
                                background: 'transparent', border: 'none', color: '#fff', fontSize: '1.5rem', cursor: 'pointer'
                            }}
                        >
                            ×
                        </button>
                    </div>

                    {/* Tabs */}
                    <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                        {['status', 'logs', 'config'].map(tab => (
                            <button
                                key={tab}
                                onClick={() => setActiveTab(tab)}
                                style={{
                                    flex: 1,
                                    background: activeTab === tab ? 'rgba(255,255,255,0.1)' : 'transparent',
                                    border: 'none',
                                    color: activeTab === tab ? '#fff' : 'rgba(255,255,255,0.5)',
                                    padding: '12px',
                                    cursor: 'pointer',
                                    textTransform: 'capitalize',
                                    fontSize: '0.9rem'
                                }}
                            >
                                {tab}
                            </button>
                        ))}
                        {onRestartBackend && (
                            <button
                                onClick={() => onRestartBackend()}
                                style={{
                                    background: '#10b981',
                                    border: 'none',
                                    color: '#0b1e16',
                                    padding: '8px 14px',
                                    cursor: 'pointer',
                                    fontWeight: 600,
                                    fontSize: '0.9rem',
                                    marginRight: 12,
                                    borderRadius: 10
                                }}
                            >
                                Restart Backend
                            </button>
                        )}
                        {onResetPermissions && (
                            <button
                                onClick={() => onResetPermissions()}
                                style={{
                                    background: 'rgba(255,255,255,0.08)',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                    color: '#e5e7eb',
                                    padding: '8px 12px',
                                    cursor: 'pointer',
                                    fontWeight: 500,
                                    fontSize: '0.9rem',
                                    marginRight: 12,
                                    borderRadius: 10
                                }}
                            >
                                Fix macOS Permissions
                            </button>
                        )}
                    </div>

                    {/* Content */}
                    <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
                        {activeTab === 'status' && status && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '16px' }}>
                                <MetricCard label="Uptime" value={`${(status.uptime_seconds / 60).toFixed(1)} min`} />
                                <MetricCard label="Memory (RSS)" value={`${status.memory_mb} MB`} />
                                <MetricCard label="Battery" value={status.battery_percent !== undefined ? `${status.battery_percent}%` : 'N/A'} />
                                <MetricCard label="Power Source" value={status.battery_status || 'Unknown'} style={{ fontSize: '0.9rem' }} />
                            <MetricCard label="Queue Size" value={status.queue_size} />
                            <MetricCard label="Captured Count" value={status.captured_count} />
                            <MetricCard label="Active Segment" value={status.active_segment_id} />
                            <MetricCard label="Input Events Seen" value={status.input_events_seen ?? 0} />
                            <MetricCard label="Listeners Started" value={status.listeners_started ? "yes" : "no"} />
                            <MetricCard label="Sec Since Last Input" value={status.seconds_since_last_input ?? '—'} />
                            <MetricCard label="Device" value={status.device} />
                            <MetricCard label="CPU Load" value={status.cpu_load_1m} />
                        </div>
                        )}

                        {activeTab === 'status' && !status && (
                            <div style={{ color: '#ef4444', textAlign: 'center', marginTop: '40px' }}>
                                <h3>Backend is offline</h3>
                                {bootstrapLogs.length > 0 && <p>Please wait, initializing environment...</p>}
                            </div>
                        )}

                        {activeTab === 'logs' && (
                            <div style={{
                                background: '#000',
                                padding: '16px',
                                borderRadius: '8px',
                                fontFamily: 'monospace',
                                fontSize: '0.8rem',
                                color: '#0f0',
                                height: '100%',
                                overflowY: 'auto',
                                whiteSpace: 'pre-wrap'
                            }}>
                                {displayLogs.length === 0 ? "No logs..." : displayLogs.join('\n')}
                            </div>
                        )}

                        {activeTab === 'config' && config && (
                            <pre style={{
                                background: 'rgba(0,0,0,0.3)',
                                padding: '16px',
                                borderRadius: '8px',
                                color: '#e2e8f0',
                                overflow: 'auto'
                            }}>
                                {JSON.stringify(config, null, 2)}
                            </pre>
                        )}
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

const MetricCard = ({ label, value }) => (
    <div style={{
        background: 'rgba(255,255,255,0.05)',
        padding: '16px',
        borderRadius: '12px',
        border: '1px solid rgba(255,255,255,0.05)'
    }}>
        <div style={{ color: 'rgba(255,255,255,0.5)', fontSize: '0.85rem', marginBottom: '4px' }}>{label}</div>
        <div style={{ color: '#fff', fontSize: '1.2rem', fontWeight: 500 }}>{value}</div>
    </div>
);

export default DebugDashboard;
