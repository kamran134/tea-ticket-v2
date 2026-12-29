import { useEffect, useRef, useState } from 'react';
import { api, type DashboardData } from '../../services/api';
import './sales-dashboard.css';

const colors = ['#7aa2ff', '#ff8a65', '#4ddba3', '#f6cf62', '#c79cff', '#5fd6e8', '#ff6f9c', '#b5e26a'];
const money = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Baku', hour: '2-digit', minute: '2-digit' });
const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Baku', day: '2-digit', month: '2-digit' });

function DailyRevenue({ daily }: Pick<DashboardData, 'daily'>) {
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth;
  }, [daily.length]);
  const peak = daily.reduce((max, day) => Math.max(max, day.revenue), 1);
  return (
    <section>
      <h3>Выручка по дням · AZN</h3>
      <p>Все доступные мероприятия, включая скрытые</p>
      {daily.length ? <div className="sales-bars" ref={scroll}>
        {daily.map(day => (
          <div key={day.date} title={day.date + ' · ' + money.format(day.revenue) + ' AZN'}>
            <b>{money.format(day.revenue)}</b>
            <div style={{ height: 104 * day.revenue / peak }} />
            <span>{day.date.slice(5).split('-').reverse().join('.')}</span>
          </div>
        ))}
      </div> : <p>Нет подтверждённых билетов</p>}
    </section>
  );
}

function SalesChart({ events, now }: DashboardData) {
  const [hours, setHours] = useState(0);
  const first = events.reduce((t, e) => Math.min(t, e.start), now - 60000);
  const start = hours ? Math.max(first, now - hours * 3600000) : first;
  const span = now - start;
  const x = (t: number) => 96 * (t - start) / span;
  let peak = 1;
  const lines = events.map(event => {
    let total = 0;
    const points: number[][] = [];
    for (const [minute, delta] of event.changes) {
      if (minute >= start) {
        if (!points.length) points.push([0, total]);
        points.push([x(minute), total + delta]);
        peak = Math.max(peak, total);
      }
      total += delta;
    }
    points.push([96, total]);
    peak = Math.max(peak, total);
    return { points, total };
  });
  const step = Math.ceil(peak / 4);
  const y = (value: number) => 100 - 25 * value / step;
  return (
    <section>
      <div className="sales-heading">
        <h3>Подтверждённые билеты</h3>
        <div className="sales-range">
          {[1, 3, 6, 12, 24, 0].map(h => (
            <button key={h} aria-pressed={hours === h} onClick={() => setHours(h)}>{h ? h + ' ч' : 'Всё'}</button>
          ))}
        </div>
      </div>
      <p>Нарастающим итогом по активным мероприятиям, включая стафф и бесплатные билеты</p>
      <div className="sales-plot">
        {[0, 1, 2, 3, 4].map(i => (
          <div className="sales-grid" key={i} style={{ bottom: i * 25 + '%' }}><span>{i * step}</span></div>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {lines.map(({ points }, i) => (
            <path key={events[i].id} d={'M0 ' + y(points[0][1]) + points.map(([px, n]) => 'H' + px + 'V' + y(n)).join('')}
              stroke={colors[i % colors.length]} strokeWidth="2.5" fill="none" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        {[0, 1, 2, 3, 4].map(i => {
          const t = start + span * i / 4;
          return <span key={i} className="sales-tick" style={{ left: i * 24 + '%' }}>
            {span >= 86400000 && <>{date.format(t)}<br /></>}{time.format(t)}
          </span>;
        })}
        {lines.map(({ total }, i) => (
          <i key={events[i].id} style={{ top: y(total) + '%', background: colors[i % colors.length] }} />
        ))}
      </div>
      <div className="sales-legend">
        {events.map((e, i) => <span key={e.id} style={{ color: colors[i % colors.length] }}>
          ● {e.name} {e.date && date.format(new Date(e.date))} · <b>{lines[i].total}</b>
        </span>)}
      </div>
    </section>
  );
}

function LiveMetrics({ events }: Pick<DashboardData, 'events'>) {
  const sum = (metric: (event: DashboardData['events'][number]) => number) =>
    events.reduce((total, event) => total + metric(event), 0);
  const paid = sum(e => e.paid);
  const revenue = sum(e => e.revenue);
  const confirmed = sum(e => e.confirmed);
  const held = sum(e => e.held);
  const free = sum(e => Math.max(0, e.capacity - e.confirmed - e.held));
  const checkedIn = sum(e => e.checkedIn);
  const metrics = [
    ['Сегодня', money.format(sum(e => e.todayRevenue)) + ' AZN', 'Куплено билетов · ' + sum(e => e.todayPaid)],
    ['За последние 60 минут', money.format(sum(e => e.hourRevenue)) + ' AZN', 'Куплено билетов · ' + sum(e => e.hourPaid)],
    ['Выручка за всё время', money.format(revenue) + ' AZN', 'Куплено билетов · ' + paid],
    ['Средняя цена билета', paid ? money.format(revenue / paid) + ' AZN' : '—', 'После скидок, без бесплатных'],
    ['Свободные места', free, 'В брони и на проверке · ' + held],
    ['Прошли на входе', checkedIn + ' из ' + confirmed, 'Ещё ожидаем · ' + (confirmed - checkedIn)],
  ];
  return (
    <section>
      <h3>Сводка по активным мероприятиям</h3>
      <p>Продажи за день и час считаются по времени подтверждения оплаты</p>
      <div className="sales-summary">
        {metrics.map(([label, value, note]) => (
          <div key={label}><span>{label}</span><b>{value}</b><p>{note}</p></div>
        ))}
      </div>
    </section>
  );
}

export function SalesDashboard() {
  const [data, setData] = useState<DashboardData>();
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [deltas, setDeltas] = useState(new Map<string, number>());
  const previous = useRef(new Map<string, number>());
  useEffect(() => {
    let stopped = false;
    let timer: number;
    let controller: AbortController;
    async function refresh() {
      controller = new AbortController();
      const { signal } = controller;
      timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const next = await api.getDashboard(signal);
        window.clearTimeout(timer);
        if (stopped) return;
        const changes = new Map<string, number>();
        const counts = new Map<string, number>();
        for (const e of next.events) {
          const total = e.confirmed;
          counts.set(e.id, total);
          changes.set(e.id, total - (previous.current.get(e.id) ?? total));
        }
        previous.current = counts;
        setDeltas(changes);
        setData(next);
        setFailed(false);
        setRefreshing(false);
        timer = window.setTimeout(() => controller.abort(), 30000);
        await api.waitForDashboard(next.revision, signal);
        window.clearTimeout(timer);
        if (!stopped) timer = window.setTimeout(refresh, 100);
      } catch {
        window.clearTimeout(timer);
        if (!stopped) {
          setFailed(true);
          setRefreshing(false);
          timer = window.setTimeout(refresh, 3000);
        }
      }
    }
    void refresh();
    return () => { stopped = true; window.clearTimeout(timer); controller.abort(); };
  }, [revision]);

  return (
    <div className="sales-board">
      <div className="sales-heading">
        <div>
          <h2>Панель продаж</h2>
          <p>Время по Баку · {failed ? 'Связь потеряна' : data ? 'В реальном времени' : 'Подключение…'}</p>
        </div>
        <button disabled={refreshing} onClick={() => { setRefreshing(true); setRevision(v => v + 1); }} aria-label="Обновить данные">
          <span style={{ color: failed ? '#ff887d' : '#4ddba3' }}>● </span>
          {refreshing || (!data && !failed) ? 'Обновление…' : data ? 'Данные на ' + time.format(data.now) : 'Повторить'} ↻
        </button>
      </div>
      {failed && <div role="alert">Данные могут устареть. Повторное подключение через 3 с.</div>}
      {data && <>
        <div className="sales-cards">
          {data.events.map((e, i) => {
            const delta = deltas.get(e.id) ?? 0;
            const occupied = e.confirmed;
            const color = colors[i % colors.length];
            return (
              <section key={e.id} style={{ borderTopColor: color }}>
                <div className="sales-heading">
                  <h3 style={{ color }}>{e.name}</h3>
                  {e.date && <span>{date.format(new Date(e.date))} · {time.format(new Date(e.date))}</span>}
                  {delta !== 0 && <strong style={{ color: delta > 0 ? '#4ddba3' : '#ff887d' }}>{delta > 0 && '+'}{delta}</strong>}
                </div>
                <div className="sales-metrics">
                  <div>Куплено<b>{e.paid}</b></div>
                  <div>Стафф<b>{e.staff}</b></div>
                  <div>Занято<b>{occupied} <small>из {e.capacity}</small></b></div>
                </div>
                <div className="sales-track"><div style={{ background: color, width: (e.capacity ? Math.min(100, occupied / e.capacity * 100) : 0) + '%' }} /></div>
                <strong>{money.format(e.revenue)} AZN</strong>
              </section>
            );
          })}
        </div>
        {!data.events.length && <p>Нет активных мероприятий</p>}
        <DailyRevenue daily={data.daily} />
        {!!data.events.length && <SalesChart {...data} />}
        {!!data.events.length && <LiveMetrics events={data.events} />}
      </>}
    </div>
  );
}
