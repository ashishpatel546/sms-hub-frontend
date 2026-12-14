'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  adminSchools,
  type PaymentGateway,
  type PaymentGatewaySettings,
} from '@/lib/sms-api';
import { apiErrorMessage } from '@/lib/utils';

// Same rule as sms-backend's isValidVpa (direct-upi.rules.ts).
const VPA_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,255}@[a-zA-Z]{2,64}$/;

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
  const vpaChanged =
    !!saved?.upiVpa && vpaTrim.toLowerCase() !== saved.upiVpa;

  async function save() {
    if (missing || vpaInvalid || !changed) return;
    if (
      vpaChanged &&
      !confirm(
        `Change the school's UPI ID from ${saved?.upiVpa} to ${vpaTrim.toLowerCase()}? Parents will pay the new ID from now on.`,
      )
    )
      return;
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
              onClick={() => void save()}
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
    </section>
  );
}
