import { useEffect, useState } from 'react';
import {
  Battery,
  Check,
  Copy,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { usePhone } from '../context/PhoneContext';

interface PairingData {
  pairingCode: string;
  expiresAt: string;
  serverUrls: string[];
  desktopName: string;
  qrDataUrl: string;
}

export function PairPhoneModal() {
  const { pairModalOpen, closePairModal, devices, refreshDevices } = usePhone();
  const [pairing, setPairing] = useState<PairingData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const generateCode = async () => {
    setError('');
    setLoading(true);
    try {
      const res = await api.post('/devices/pairing-code');
      setPairing(res.data.data as PairingData);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to generate pairing code'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (pairModalOpen) {
      refreshDevices();
      generateCode();
    }
  }, [pairModalOpen]);

  if (!pairModalOpen) return null;

  const handleUnpair = async (id: string) => {
    try {
      await api.delete(`/devices/${id}`);
      await refreshDevices();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to unpair device'));
    }
  };

  const copyCode = () => {
    if (!pairing) return;
    navigator.clipboard.writeText(pairing.pairingCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-brand-600 text-white flex items-center justify-center">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">Connect Android Phone</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Pair the CallFlow Companion app over Wi-Fi to dial leads with one click
              </p>
            </div>
          </div>
          <button
            onClick={closePairModal}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
            {/* QR Code */}
            <div className="flex flex-col items-center justify-center p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              {loading || !pairing ? (
                <div className="w-52 h-52 flex items-center justify-center text-xs text-slate-500">
                  Generating QR code...
                </div>
              ) : (
                <img
                  src={pairing.qrDataUrl}
                  alt="Desktop pairing QR code"
                  className="w-52 h-52 rounded-xl bg-white p-2 shadow-sm"
                />
              )}
              <button
                onClick={generateCode}
                disabled={loading}
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 dark:text-indigo-400 hover:underline"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh QR & Code</span>
              </button>
            </div>

            {/* Manual Pairing Info */}
            <div className="space-y-4">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  6-Character Pairing Code
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 font-mono text-2xl font-bold tracking-[0.25em] text-brand-600 dark:text-indigo-300">
                    {pairing?.pairingCode ?? '------'}
                  </div>
                  <button
                    onClick={copyCode}
                    className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                    title="Copy pairing code"
                  >
                    {copied ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Desktop Server URL (LAN Wi-Fi)
                </div>
                <div className="mt-1 space-y-1">
                  {(pairing?.serverUrls ?? []).map((url) => (
                    <div
                      key={url}
                      className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 font-mono text-xs select-all"
                    >
                      {url}
                    </div>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Ensure both your Windows PC and Android phone are on the same Wi-Fi network.
                </p>
              </div>

              <div className="p-3 rounded-xl bg-indigo-50/80 dark:bg-indigo-500/10 border border-indigo-200/70 dark:border-indigo-500/20 text-xs text-slate-700 dark:text-slate-300 flex gap-2.5">
                <ShieldCheck className="w-4 h-4 text-brand-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  Clicking <strong>Call</strong> sends the phone number to your Android native dialer (<code>ACTION_DIAL</code>) so you confirm and place SIM calls safely without manual typing.
                </div>
              </div>
            </div>
          </div>

          {/* Paired Devices List */}
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">
              Paired Android Devices ({devices.length})
            </h4>
            {devices.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500 text-center">
                No Android phone paired yet. Open <strong>CallFlow Companion</strong> on your Android phone and scan the QR code above.
              </div>
            ) : (
              <div className="space-y-2">
                {devices.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                          d.isConnected
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                        }`}
                      >
                        <Smartphone className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold truncate">{d.deviceName}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              d.isConnected
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {d.isConnected ? 'CONNECTED' : 'DISCONNECTED'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-3 mt-0.5">
                          {d.androidVersion && <span>{d.androidVersion}</span>}
                          {d.networkType && (
                            <span className="inline-flex items-center gap-1">
                              <Wifi className="w-3 h-3" /> {d.networkType}
                            </span>
                          )}
                          {typeof d.batteryLevel === 'number' && (
                            <span className="inline-flex items-center gap-1">
                              <Battery className="w-3 h-3" /> {d.batteryLevel}%
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => handleUnpair(d.id)}
                      className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10"
                      title="Unpair device"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
