import { useTranslation } from 'react-i18next';
import PhoneInput, { isValidPhoneNumber } from 'react-phone-number-input';
import 'react-phone-number-input/style.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function validBuyer(name: string, phone: string | undefined, email: string) {
  return !!name.trim() && !!phone && isValidPhoneNumber(phone) && EMAIL_RE.test(email.trim());
}
export function BuyerFields({name, phone, email, setName, setPhone, setEmail, emailLabel}: {
  name: string; phone?: string; email: string; emailLabel?: string;
  setName: (v:string) => void; setPhone: (v?:string) => void; setEmail: (v:string) => void;
}) {
  const { t } = useTranslation();
  return <>
    {/* data-clarity-mask: buyer and guest contacts must not reach session recordings. */}
    <div data-clarity-mask="true">
      <label htmlFor="register-name" className="block text-sm font-medium text-gray-700 mb-1">{t('register.yourName')}</label>
      <input
        id="register-name"
        data-testid="register-name"
        type="text" maxLength={200}
        className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
        value={name}
        onChange={e => setName(e.target.value)}
        required
      />
    </div>

    <div data-clarity-mask="true">
      <label htmlFor="register-phone" className="block text-sm font-medium text-gray-700 mb-1">{t('register.phoneLabel')}</label>
      <PhoneInput
        international
        defaultCountry="AZ"
        placeholder="XX XXX XX XX"
        value={phone}
        onChange={setPhone}
        limitMaxLength
        numberInputProps={{ id: 'register-phone', 'data-testid': 'register-phone' }}
        required
      />
      {!!phone && !isValidPhoneNumber(phone) && (
        <p className="text-xs text-red-500 mt-1">{t('register.phoneInvalid')}</p>
      )}
    </div>

    <div data-clarity-mask="true">
      <label htmlFor="register-email" className="block text-sm font-medium text-gray-700 mb-1">{emailLabel ?? t('register.emailLabel')}</label>
      <input
        id="register-email"
        data-testid="register-email"
        type="email" maxLength={200}
        placeholder={t('register.emailPlaceholder')}
        className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
        value={email}
        onChange={e => setEmail(e.target.value)}
        required
      />
      {!!email.trim() && !EMAIL_RE.test(email.trim()) && (
        <p className="text-xs text-red-500 mt-1">{t('register.emailInvalid')}</p>
      )}
    </div>
  </>;
}
