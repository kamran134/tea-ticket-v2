import { useState, useEffect } from 'react';
import type { Contacts, Venue } from '../../types';
import { adminRequest } from '../../services/api';
import { toast } from '../../services/toast';

const empty: Contacts = { name:'', address:'', phone:'', whatsapp:'', instagram:'', website:'', map:'', ru:'', az:'', en:'' };
const labels = { name:'Название заведения', address:'Адрес', phone:'Телефон', whatsapp:'WhatsApp', instagram:'Instagram (https://…)', website:'Сайт (https://…)', map:'Карта (https://…)' };
type Template = { id: string; name: string; content: Contacts };
const field = 'w-full rounded-lg border bg-white px-3 py-2 text-sm';
export function ContactEditor({value, change}: {value: Venue['contacts']; change: (v: Contacts | null) => void}) {
  const [templates,setTemplates] = useState<Template[]>([]);
  const [selected,select] = useState('');
  const [name,setName] = useState('');
  const [lang,setLang] = useState<'ru'|'az'|'en'>('ru');
  useEffect(() => {
    adminRequest<Template[]>('contact-templates').then(setTemplates).catch(() => toast.error('Ошибка загрузки шаблонов'));
  },[]);
  async function save(id = '') {
    try {
      const saved = await adminRequest<Template>('contact-templates' + (id ? '/' + id : ''),'POST',{name:name || value?.name, content:value});
      setTemplates(prev => [...prev.filter(item => item.id !== id),saved]);
      select(saved.id); setName(saved.name); toast.success('Шаблон сохранён');
    } catch(e) { toast.error((e as Error).message); }
  }
  async function remove() {
    if (!confirm('Удалить шаблон? Уже добавленные блоки сохранятся.')) return;
    try {
      await adminRequest('contact-templates/' + selected,'DELETE');
      setTemplates(prev => prev.filter(item => item.id !== selected));
      select(''); setName('');
    } catch(e) { toast.error((e as Error).message); }
  }
  return <section className="rounded-xl border p-3 space-y-3 text-sm my-2">
    <label className="flex gap-2 font-semibold"><input type="checkbox" checked={!!value} onChange={() => {
      change(value ? null : empty); select(''); setName('');
    }}/>Контакты заведения</label>
    {value && <>
      <select aria-label="Шаблон заведения" className={field} value={selected} onChange={e => {
        const tpl = templates.find(item => item.id === e.target.value);
        select(e.target.value); change(tpl?.content ?? empty); setName(tpl?.name ?? '');
      }}>
        <option value="">Новый блок</option>
        {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <div className="grid sm:grid-cols-2 gap-2">
        {(Object.keys(labels) as (keyof typeof labels)[]).map(k => <input className={field} key={k}
          type={['instagram','website','map'].includes(k) ? 'url' : 'text'} required={k === 'name'}
          placeholder={labels[k]} aria-label={labels[k]} value={value[k]} onChange={e => change({...value,[k]:e.target.value})}/>)}
      </div>
      <div className="flex items-center gap-3">Описание
        {(['ru','az','en'] as const).map(k => <button type="button" key={k} className={lang === k ? 'font-bold underline' : ''} onClick={() => setLang(k)}>{k.toUpperCase()}</button>)}
      </div>
      <textarea className={field} maxLength={1000} placeholder="Коротко о заведении" value={value[lang]} onChange={e => change({...value,[lang]:e.target.value})}/>
      <input className={field} placeholder="Имя шаблона" value={name} maxLength={100} onChange={e => setName(e.target.value)}/>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="font-semibold" onClick={() => save()}>{selected ? 'Сохранить копию' : 'Сохранить как шаблон'}</button>
        {selected && <><button type="button" onClick={() => save(selected)}>Обновить шаблон</button>
          <button type="button" className="text-red-600" onClick={remove}>Удалить шаблон</button></>}
      </div>
    </>}
  </section>;
}
