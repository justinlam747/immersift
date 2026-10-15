import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { PhonePairing } from '../core/phoneProtocol';
import { isLocalPhoneAddress, phonePairingCode } from '../core/phonePairing';

export default function PhonePairingCard({ pairing, onRenew }: { pairing: PhonePairing; onRenew: () => void }) {
  const [selected, setSelected] = useState('');
  const [manual, setManual] = useState(false);
  const [now, setNow] = useState(Date.now);
  const addresses = pairing.addresses.filter(isLocalPhoneAddress);
  const address = addresses.includes(selected) ? selected : addresses[0];
  const expired = now >= pairing.expiresAt;
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing.id]);
  return <div className="phone-pairing">
    {expired ? <p role="status">Pairing code expired. Generate a new code to connect.</p> : <>
      {address && <>
        <div className="phone-pairing-qr"><QRCodeSVG value={phonePairingCode(pairing, address, now)} size={176} marginSize={4} level="M" role="img" aria-label="iPhone pairing QR code" /></div>
        <p className="phone-pairing-hint">Scan with immersift Camera to pair.</p>
        {manual && <label className="field-label">Connection address<select aria-label="Pairing connection address" value={address} onChange={event => setSelected(event.target.value)}>
          {addresses.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>}
      </>}
      {(manual || !address) && <><span className="field-label">Manual pairing code</span><strong>{pairing.code}</strong></>}
      {!address && <><span className="field-label">Computer address</span>{pairing.addresses.length ? pairing.addresses.map(value => <p key={value}>{value}</p>) : <p>Connect this computer to a local network first.</p>}</>}
    </>}
    <div className="phone-pairing-actions">
      <button className="button secondary" aria-label="Manual connection" aria-expanded={manual} disabled={expired || !address} onClick={() => setManual(value => !value)}>Manual</button>
      <button className="button secondary" aria-label="New pairing code" onClick={onRenew}>New code</button>
    </div>
  </div>;
}
