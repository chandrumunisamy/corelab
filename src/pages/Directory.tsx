import { ArrowUpRight, CalendarDays, Search, SlidersHorizontal, TestTubes } from 'lucide-react';
import { SelectField } from '../components/SelectField';
import { useId, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { InstrumentArtwork } from '../components/InstrumentArtwork';
import { useRegistry } from '../lib/registry';
import type { Bootstrap, Instrument } from '../../shared/types';

export { money } from '../lib/format';
import { money } from '../lib/format';

export function userName(b: Bootstrap, id: string) {
  return b.users.find((u) => u.id === id)?.name ?? id;
}

export function when(s: string) {
  return new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function day(s: string) {
  return new Date(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

const accessOptions = [
  { value: 'network', label: 'Open to facility members' },
  { value: 'approved', label: 'Permission required' },
  { value: 'collaboration', label: 'Collaboration' },
];

function asOptions(values: string[]) {
  return [...new Set(values)].sort().map((value) => ({ value, label: value }));
}

export default function Directory() {
  const { data } = useRegistry();
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const department = params.get('department') ?? '';
  const category = params.get('category') ?? '';
  const mode = params.get('mode') ?? '';
  const access = params.get('access') ?? '';
  const filterCount = [department, category, access].filter(Boolean).length;
  const instruments = data?.instruments;

  const departments = useMemo(() => asOptions(instruments?.map((i) => i.department) ?? []), [instruments]);
  const categories = useMemo(() => asOptions(instruments?.map((i) => i.category) ?? []), [instruments]);
  const results = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (instruments ?? []).filter((instrument) => {
      if (department && instrument.department !== department) return false;
      if (category && instrument.category !== category) return false;
      if (mode && instrument.mode !== mode) return false;
      if (access && instrument.access !== access) return false;
      const content = [
        instrument.name, instrument.model, instrument.description, instrument.category,
        instrument.department, instrument.location, instrument.resolution,
        ...instrument.capabilities, ...instrument.sampleTypes,
      ].join(' ').toLowerCase();
      return terms.every((term) => content.includes(term));
    });
  }, [instruments, query, department, category, mode, access]);

  function updateFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  return (
    <main className="app-shell directory" id="main-content">
      <header className="lab-hero">
        <LaboratoryPhoto />
        <div className="lab-hero-content">
          <h1>Instrument directory</h1>
          <p>Search by technique, sample, or department.</p>
          <div className="directory-search">
            <Search size={20} aria-hidden="true" />
            <input type="search" aria-label="Search instruments" placeholder="Search the instrument register"
              value={query} onChange={(event) => updateFilter('q', event.target.value)} />
          </div>
        </div>
      </header>

      {data && (
        <>
          <div className="directory-toolbar">
            <div className="workflow-switch" role="group" aria-label="Instrument workflow">
              {[{ value: '', label: 'All instruments', icon: undefined, shortLabel: 'All' },
                { value: 'scheduled', label: 'Bookable', icon: CalendarDays },
                { value: 'queue', label: 'Sample queue', icon: TestTubes }].map(({ value, label, icon: Icon, shortLabel }) => (
                <button type="button" key={value} aria-label={label} aria-pressed={mode === value} onClick={() => updateFilter('mode', value)}>
                  {Icon && <Icon size={15} aria-hidden="true" />}
                  {shortLabel ? <><span className="workflow-long">{label}</span><span className="workflow-short">{shortLabel}</span></> : label}
                </button>
              ))}
            </div>
            <details className="directory-filters">
              <summary><SlidersHorizontal size={16} aria-hidden="true" />Filters{filterCount > 0 && <span className="filter-count">{filterCount}</span>}</summary>
              <div className="directory-filter-fields">
                <Filter label="Department" value={department} options={departments} onChange={(value) => updateFilter('department', value)} />
                <Filter label="Category" value={category} options={categories} onChange={(value) => updateFilter('category', value)} />
                <Filter label="Access tier" value={access} options={accessOptions} onChange={(value) => updateFilter('access', value)} />
              </div>
            </details>
          </div>

          <section aria-label="Matching instruments" className="directory-results">
            <div className="directory-result-count">
              <span role="status">{results.length} of {data.instruments.length} instruments</span>
              {Boolean(query || mode || filterCount) && (
                <button className="linklike" type="button" onClick={() => setParams({}, { replace: true })}>
                  Clear filters
                </button>
              )}
            </div>
            {results.length ? (
              <>
                <div className="register-columns" aria-hidden="true">
                  <span>Instrument</span>
                  <span>Location</span>
                  <span>Workflow</span>
                  <span>Standard rate</span>
                </div>
                <ul className="register-list" role="list">
                  {results.map((instrument) => <InstrumentRow key={instrument.id} instrument={instrument} data={data} />)}
                </ul>
              </>
            ) : <p className="directory-empty">No instruments match your search.</p>}
          </section>
        </>
      )}
    </main>
  );
}

function Filter({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const id = useId();
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <SelectField id={id} label={label} value={value || 'any'} onChange={(next) => onChange(next === 'any' ? '' : next)}
      options={[{ value: 'any', label: 'Any' }, ...options]} />
  </div>;
}

export function LaboratoryPhoto() {
  return <figure className="lab-photo">
    <img src="/sem-chamber.jpg" alt="Specimen chamber of a scanning electron microscope" />
    <figcaption><a href="https://commons.wikimedia.org/wiki/File:Scanning_electron_microscope_-_UFCH_JH_(2020)_04.jpg"
      target="_blank" rel="noreferrer">SEM specimen chamber <ArrowUpRight size={12} aria-hidden="true" /></a></figcaption>
  </figure>;
}

function InstrumentRow({ instrument, data }: { instrument: Instrument; data: Bootstrap }) {
  const { user, certifications, accessRequests } = data;
  const staffRun = instrument.mode === 'queue';
  const hasAccess = instrument.access === 'network' || instrument.department === user.department
    || accessRequests.some((request) => request.instrumentId === instrument.id && request.userId === user.id && request.status === 'approved');
  const trained = certifications.some((certification) => certification.instrumentId === instrument.id
    && certification.userId === user.id && certification.level === 'independent' && Date.parse(certification.expires) >= Date.now());
  const accessLabel = instrument.status === 'maintenance' ? 'Maintenance'
    : !hasAccess ? 'Permission required'
    : staffRun ? 'Staff operates'
    : trained ? 'Training current' : 'Operator training required';
  const accessTone = instrument.status === 'maintenance' ? 'down'
    : !hasAccess || (!staffRun && !trained) ? 'review' : 'ready';
  const rate = staffRun ? instrument.sampleRate + instrument.consumableRate : instrument.hourlyRate;

  return (
    <li>
      <Link className="register-entry" to={`/instruments/${instrument.id}`}>
        <span className="register-identity">
          <span className="register-art"><InstrumentArtwork kind={instrument.image} /></span>
          <span className="register-title">
            <strong>{instrument.name}</strong>
            <small><span className="register-department">{instrument.department} · </span>{instrument.category} · {instrument.resolution}</small>
          </span>
        </span>
        <span className="register-location">
          <span>{instrument.department}</span>
          <small>{instrument.location}</small>
        </span>
        <span className="register-workflow">
          <span>{staffRun ? 'Sample queue' : `${instrument.blockHours} hr blocks`}</span>
          <small className={`register-status ${accessTone}`}>{accessLabel}</small>
        </span>
        <span className="register-rate">
          <strong>{money(rate)}</strong>
          <small>/{staffRun ? ' sample' : ' hr'}</small>
        </span>
        <span className="register-arrow" aria-hidden="true"><ArrowUpRight size={17} /></span>
      </Link>
    </li>
  );
}
