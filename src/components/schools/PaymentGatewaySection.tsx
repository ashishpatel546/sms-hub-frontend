'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  BadgeCheck,
  Copy,
  Download,
  Share2,
} from 'lucide-react';
import Modal from '@/components/ui/Modal';
import {
  adminSchools,
  type PaymentGateway,
  type PaymentGatewaySettings,
} from '@/lib/sms-api';
import { apiErrorMessage } from '@/lib/utils';

// Same rule as sms-backend's isValidVpa (direct-upi.rules.ts).
const VPA_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,255}@[a-zA-Z]{2,64}$/;

/** Seconds the change warning holds "Continue" back, so it is read first. */
const WARN_SECONDS = 10;

/**
 * A ₹1 payment link with no `pn`, so the UPI app shows the name the bank
 * registered for the UPI ID rather than one we supplied. The note carries a
 * claim-shaped reference (`UPI` + 8), which the Android app requires. No
 * `tr`: banks refuse it app-to-app for counter-QR merchant IDs.
 */
function checkLink(vpa: string, ref: string): string {
  return `upi://pay?pa=${encodeURIComponent(vpa).replace(/%40/g, '@')}&am=1.00&cu=INR&tn=${encodeURIComponent(`Colegios UPI check ${ref}`)}`;
}

function newCheckRef(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return 'UPI' + Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

const OPTIONS: { value: PaymentGateway; title: string; body: string }[] = [
  {
    value: 'RAZORPAY',
    title: 'Razorpay',
    body: 'Parents pay through Razorpay checkout. Needs the Razorpay keys under Secrets.',
  },
  {
    value: 'DIRECT_UPI',
    title: 'Direct UPI',
    body: "Parents pay the school's own bank UPI ID with no gateway fee, enter the UTR, and fee staff approve it against the bank statement.",
  },
];

/**
 * Which online gateway a school's parents pay through. Direct UPI needs the
 * UPI ID from the school's bank-issued QR and the payee name parents see.
 * Whoever can change the UPI ID decides where parents' money goes, so the
 * backend logs every change with the old and new values.
 */
export default function PaymentGatewaySection({ slug }: { slug: string }) {
  const [saved, setSaved] = useState<PaymentGatewaySettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [gateway, setGateway] = useState<PaymentGateway>('RAZORPAY');
  const [vpa, setVpa] = useState('');
  const [payee, setPayee] = useState('');
  const [bank, setBank] = useState('');
  const [busy, setBusy] = useState(false);
  // ₹1 check: the UPI ID being checked and its QR, then the answer.
  const [checking, setChecking] = useState<string | null>(null);
  const [checkQr, setCheckQr] = useState('');
  const [recording, setRecording] = useState(false);
  const [verifiedVpa, setVerifiedVpa] = useState<string | null>(null);
  // Change warning with its countdown.
  const [warning, setWarning] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    let cancelled = false;
    adminSchools
      .getPaymentGateway(slug)
      .then((g) => {
        if (cancelled) return;
        setSaved(g);
        setGateway(g.gateway);
        setVpa(g.upiVpa ?? '');
        setPayee(g.upiPayeeName ?? '');
        setBank(g.upiBankName ?? '');
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    if (!warning || wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [warning, wait]);

  const vpaTrim = vpa.trim();
  const vpaInvalid = vpaTrim !== '' && !VPA_RE.test(vpaTrim);
  const missing =
    gateway === 'DIRECT_UPI' && (vpaTrim === '' || payee.trim() === '');
  const changed =
    !!saved &&
    (gateway !== saved.gateway ||
      vpaTrim.toLowerCase() !== (saved.upiVpa ?? '') ||
      payee.trim() !== (saved.upiPayeeName ?? '') ||
      bank.trim() !== (saved.upiBankName ?? ''));
  const vpaLower = vpaTrim.toLowerCase();
  const vpaChanged =
    gateway === 'DIRECT_UPI' && !!saved?.upiVpa && vpaLower !== saved.upiVpa;
  const payeeChanged =
    gateway === 'DIRECT_UPI' &&
    !!saved?.upiPayeeName &&
    payee.trim() !== saved.upiPayeeName;

  /** Changing where parents' money goes, or the name they see, warns first. */
  function save() {
    if (missing || vpaInvalid || !changed) return;
    if (vpaChanged || payeeChanged) {
      setWait(WARN_SECONDS);
      setWarning(true);
      return;
    }
    void commit();
  }

  function startCheck() {
    if (!vpaLower || vpaInvalid) return;
    const link = checkLink(vpaLower, newCheckRef());
    setCheckQr('');
    setChecking(vpaLower);
    QRCode.toDataURL(link, { width: 220, margin: 1 })
      .then(setCheckQr)
      .catch(() => setCheckQr(''));
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied`);
    } catch {
      toast.error('Could not copy');
    }
  }

  function saveQr() {
    const a = document.createElement('a');
    a.href = checkQr;
    a.download = `upi-check-${checking}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /**
   * Sends the ₹1 QR to someone else (e.g. the school's accountant on
   * WhatsApp) through the phone's share sheet; saves it where sharing a
   * file is not possible (most desktops).
   */
  async function shareQr() {
    if (!checkQr || !checking) return;
    try {
      const blob = await (await fetch(checkQr)).blob();
      const file = new File([blob], `upi-check-${checking}.png`, {
        type: 'image/png',
      });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          text: `Please scan this QR in any UPI app and check the account name shown for ${checking} (₹1 test payment).`,
        });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
    saveQr();
    toast('Sharing is not available here, so the QR was saved instead.');
  }

  async function answer(nameMatched: boolean) {
    if (!checking) return;
    setRecording(true);
    try {
      await adminSchools.recordUpiCheck(slug, checking, nameMatched);
      if (nameMatched) {
        setVerifiedVpa(checking);
        toast.success(`Name confirmed for ${checking}`);
      } else {
        setVerifiedVpa(null);
        toast.error('Wrong name: check the UPI ID before saving');
      }
      setChecking(null);
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not record the check'));
    } finally {
      setRecording(false);
    }
  }

  async function commit() {
    setWarning(false);
    setBusy(true);
    try {
      const next = await adminSchools.updatePaymentGateway(slug, {
        gateway,
        upiVpa: vpaTrim,
        upiPayeeName: payee.trim(),
        upiBankName: bank.trim(),
      });
      setSaved(next);
      setVpa(next.upiVpa ?? '');
      toast.success('Payment gateway saved');
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not save the payment gateway'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-6">
      <h2 className="t-section text-chalk border-b border-line pb-3 mb-5">
        Payment gateway
      </h2>
      {failed ? (
        <p className="text-sm text-rose">Could not load the payment gateway.</p>
      ) : !saved ? (
        <p className="text-sm text-chalk-faint">Loading…</p>
      ) : (
        <div className="space-y-5">
          <fieldset className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <legend className="field-label mb-2">
              Parents pay online fees through
            </legend>
            {OPTIONS.map((o) => (
              <label
                key={o.value}
                className={`flex cursor-pointer gap-3 rounded-md border p-4 ${
                  gateway === o.value
                    ? 'border-mint bg-ink-850'
                    : 'border-line hover:bg-ink-850'
                }`}
              >
                <input
                  type="radio"
                  name="payment-gateway"
                  value={o.value}
                  checked={gateway === o.value}
                  onChange={() => setGateway(o.value)}
                  className="mt-1"
                />
                <span>
                  <span className="block text-sm font-medium text-chalk">
                    {o.title}
                  </span>
                  <span className="mt-1 block text-xs text-chalk-dim">
                    {o.body}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          {gateway === 'DIRECT_UPI' && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label htmlFor="pg-vpa" className="field-label">
                  UPI ID
                </label>
                <input
                  id="pg-vpa"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={vpa}
                  onChange={(e) => setVpa(e.target.value)}
                  placeholder="school@hdfcbank"
                  aria-invalid={vpaInvalid}
                  className="w-full border rounded-md px-3 py-2 text-sm font-mono"
                />
                <p
                  className={`mt-1 text-xs ${vpaInvalid ? 'text-rose' : 'text-chalk-faint'}`}
                >
                  {vpaInvalid
                    ? 'Not a valid UPI ID (name@bank).'
                    : "Exactly as on the school's bank-issued QR."}
                </p>
                {verifiedVpa && verifiedVpa === vpaLower ? (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-mint">
                    <BadgeCheck className="h-4 w-4" aria-hidden /> Name
                    confirmed
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={startCheck}
                    disabled={!vpaLower || vpaInvalid || busy}
                    title="See the name the bank has for this UPI ID before saving"
                    className="btn btn-secondary mt-2 text-xs disabled:opacity-40"
                  >
                    Verify with ₹1
                  </button>
                )}
              </div>
              <div>
                <label htmlFor="pg-payee" className="field-label">
                  Payee name
                </label>
                <input
                  id="pg-payee"
                  type="text"
                  value={payee}
                  onChange={(e) => setPayee(e.target.value)}
                  placeholder="Account holder name"
                  className="w-full border rounded-md px-3 py-2 text-sm"
                />
                <p className="mt-1 text-xs text-chalk-faint">
                  Shown to parents and in their UPI app.
                </p>
              </div>
              <div>
                <label htmlFor="pg-bank" className="field-label">
                  Bank (optional)
                </label>
                <input
                  id="pg-bank"
                  type="text"
                  value={bank}
                  onChange={(e) => setBank(e.target.value)}
                  placeholder="HDFC Bank"
                  className="w-full border rounded-md px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={save}
              disabled={busy || !changed || missing || vpaInvalid}
              className="bg-mint text-ink-950 rounded-md px-4 py-2 text-sm hover:bg-mint-bright disabled:opacity-40"
            >
              {busy ? 'Saving…' : 'Save gateway'}
            </button>
            {missing && (
              <span className="text-xs text-chalk-dim">
                Direct UPI needs the UPI ID and the payee name.
              </span>
            )}
          </div>
        </div>
      )}

      <Modal
        open={checking !== null}
        onClose={() => !recording && setChecking(null)}
        title="Verify the UPI ID with ₹1"
        description={
          <>
            Scan with any UPI app, or pay ₹1 to the UPI ID. Before you pay, it
            shows the account holder&apos;s name the bank has registered for{' '}
            <span className="font-mono text-chalk">{checking}</span>.
          </>
        }
        footer={
          <>
            <button
              className="btn btn-ghost"
              onClick={() => setChecking(null)}
              disabled={recording}
            >
              Close
            </button>
            <button
              className="btn btn-secondary"
              onClick={() => void answer(false)}
              disabled={recording}
            >
              No, wrong name
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void answer(true)}
              disabled={recording}
            >
              Yes, the name is right
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="mx-auto grid h-[236px] w-[236px] place-items-center rounded-lg bg-white p-2">
            {checkQr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={checkQr}
                alt="₹1 UPI payment QR code"
                width={220}
                height={220}
              />
            ) : (
              <span className="text-xs text-ink-950">Loading…</span>
            )}
          </div>
          {/* No "Open the UPI app": a UPI app opened by another app is
              refused for many school UPI IDs (IDFC, 2026-12-15). */}
          <div className="grid grid-cols-2 gap-2">
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void copy(checking ?? '', 'UPI ID')}
            >
              <Copy className="size-3.5" aria-hidden /> Copy UPI ID
            </button>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void copy('1', 'Amount')}
            >
              <Copy className="size-3.5" aria-hidden /> Copy amount
            </button>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => void shareQr()}
              disabled={!checkQr}
            >
              <Share2 className="size-3.5" aria-hidden /> Share QR
            </button>
            <button
              className="btn btn-secondary btn-sm"
              onClick={saveQr}
              disabled={!checkQr}
            >
              <Download className="size-3.5" aria-hidden /> Save QR
            </button>
          </div>
          <p className="text-center text-xs text-chalk-dim">
            On a phone? Copy the UPI ID and pay ₹1 to it in your UPI app, or
            share the QR to another phone and scan it there.
          </p>
          <p className="text-[13px] leading-relaxed text-chalk-dim">
            Was it the school&apos;s account name? If yes, you can pay the ₹1 to
            also check the money arrives in the school&apos;s bank account.
          </p>
        </div>
      </Modal>

      <Modal
        open={warning}
        onClose={() => setWarning(false)}
        title="Check before you change the school's UPI account"
        description="From now on, parents' fee payments go to the new account. Payments already started stay with the old UPI ID. The change is recorded in the school's activity log."
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setWarning(false)}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void commit()}
              disabled={wait > 0 || busy}
            >
              {wait > 0 ? `Continue in ${wait}s` : 'Yes, change it'}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <dl className="space-y-3 rounded-lg border border-line p-3 text-[13px]">
            {vpaChanged && (
              <div className="min-w-0">
                <dt className="font-semibold text-chalk">UPI ID</dt>
                <dd className="mt-1 break-all font-mono text-chalk-dim">
                  Now: <span className="line-through">{saved?.upiVpa}</span>
                </dd>
                <dd className="break-all font-mono font-semibold text-chalk">
                  New: {vpaLower}
                </dd>
              </div>
            )}
            {payeeChanged && (
              <div className="min-w-0">
                <dt className="font-semibold text-chalk">Payee name</dt>
                <dd className="mt-1 break-words text-chalk-dim">
                  Now:{' '}
                  <span className="line-through">{saved?.upiPayeeName}</span>
                </dd>
                <dd className="break-words font-semibold text-chalk">
                  New: {payee.trim()}
                </dd>
              </div>
            )}
          </dl>
          {vpaChanged && verifiedVpa !== vpaLower && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-edge bg-amber-tint p-3 text-xs text-amber">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              This UPI ID has not been verified with ₹1. Verify it first unless
              you are sure the name is right.
            </p>
          )}
        </div>
      </Modal>
    </section>
  );
}
