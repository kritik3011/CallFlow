import { useEffect, useState } from 'react';
import {
  Battery,
  Check,
  Copy,
  Download,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { API_BASE_URL, api, getApiErrorMessage } from '../api/client';
import { usePhone } from '../context/PhoneContext';

interface PairingData {
  pairingCode: string;
  expiresAt: string;
  serverUrls: string[];
  desktopName: string;
  qrDataUrl: string;
  apkAvailable?: boolean;
  apkDownloadUrl?: string;
  apkQrDataUrl?: string | null;
}

interface ApkInfoData {
  apkAvailable: boolean;
  fileSizeBytes: number;
  apkDownloadUrl: string;
  apkQrDataUrl: string | null;
}

export function PairPhoneModal() {
  const { pairModalOpen, closePairModal, devices, refreshDevices } = usePhone();
  const [activeTab, setActiveTab] = useState<'PAIR' | 'INSTALL'>('PAIR');
  const [pairing, setPairing] = useState<PairingData | null>(null);
  const [apkInfo, setApkInfo] = useState<ApkInfoData | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingApk, setLoadingApk] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const loadApkInfo = async () => {
    setLoadingApk(true);
    try {
      const res = await api.get('/devices/apk-info');
      setApkInfo(res.data.data as ApkInfoData);
    } catch {
      // Pairing response also carries apkInfo when available
    } finally {
      setLoadingApk(false);
    }
  };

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
      loadApkInfo();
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

  const resolvedApkQr = apkInfo?.apkQrDataUrl || pairing?.apkQrDataUrl || null;
  const resolvedApkDownloadUrl = apkInfo?.apkDownloadUrl || pairing?.apkDownloadUrl || `${API_BASE_URL}/devices/companion-apk`;
  const isApkLoading = (loadingApk || loading) && !resolvedApkQr;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-brand-600 text-white flex items-center justify-center">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">Android Companion App</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Install CallFlow Companion on any Android phone and pair over Wi-Fi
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

        {/* Mode Tabs */}
        <div className="px-6 pt-4">
          <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('PAIR')}
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'PAIR'
                  ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              1. Pair Phone (QR / Code)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('INSTALL')}
              className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'INSTALL'
                  ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              2. Install App on Any Phone (.apk)
            </button>
          </div>
        </div>

        <div className="p-6 space-y-6">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {activeTab === 'INSTALL' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
              <div className="flex flex-col items-center justify-center p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                {resolvedApkQr ? (
                  <img
                    src={resolvedApkQr}
                    alt="Download CallFlow Companion APK QR code"
                    className="w-52 h-52 rounded-xl bg-white p-2 shadow-sm"
                  />
                ) : (
                  <div className="w-52 h-52 flex flex-col items-center justify-center gap-2 text-xs text-slate-500 text-center px-4">
                    <span>
                      {isApkLoading
                        ? 'Preparing APK QR code...'
                        : 'APK download QR could not be loaded right now.'}
                    </span>
                  </div>
                )}
                <div className="mt-3 text-[11px] font-semibold text-slate-600 dark:text-slate-300 text-center">
                  Scan with any phone's Camera app
                </div>
                <button
                  type="button"
                  onClick={loadApkInfo}
                  disabled={loadingApk}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 dark:text-indigo-400 hover:underline"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingApk ? 'animate-spin' : ''}`} />
                  <span>Refresh Download QR</span>
                </button>
              </div>

              <div className="space-y-4">
                <div>
                  <h4 className="font-bold text-sm">Easy Install on Any Android Phone</h4>
                  <ol className="mt-2 space-y-2 text-xs text-slate-600 dark:text-slate-300 list-decimal list-inside">
                    <li>Connect the phone to the internet (or same Wi-Fi network if running locally on PC).</li>
                    <li>
                      Open the phone's normal <strong>Camera</strong> app and scan this QR code (or open the download URL below in Chrome).
                    </li>
                    <li>
                      Tap <strong>Download → Open → Install</strong> (allow &quot;Install unknown apps&quot; when Android asks).
                    </li>
                    <li>
                      Open <strong>CallFlow Companion</strong>, switch to the <strong>Pair Phone</strong> tab here, and scan the pairing QR!
                    </li>
                  </ol>
                </div>

                {resolvedApkDownloadUrl && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Direct APK Download Link
                    </div>
                    <div className="mt-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 font-mono text-[11px] break-all select-all">
                      {resolvedApkDownloadUrl}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <a
                    href={resolvedApkDownloadUrl}
                    download="CallFlow-Companion.apk"
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold shadow-sm"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download .apk to PC</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setActiveTab('PAIR')}
                    className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                  >
                    Next: Pair Phone →
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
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
                      Clicking <strong>Call</strong> sends the phone number to your Android phone to automatically place the call (<code>ACTION_CALL</code> when permitted) or open the pre-filled dialer without manual typing.
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs">
                <span className="text-slate-600 dark:text-slate-300">
                  Installing on a new phone? Scan a QR code to install the app directly.
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('INSTALL')}
                  className="font-semibold text-brand-600 dark:text-indigo-400 hover:underline shrink-0 ml-2"
                >
                  Install App (.apk) →
                </button>
              </div>
            </div>
          )}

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
