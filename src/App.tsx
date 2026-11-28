import { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpenText, ClipboardList, FlaskConical, Landmark, Microscope, Settings2, TestTubes, WalletCards } from 'lucide-react';
import { Routes, Route, NavLink, Link, useLocation, useNavigate } from 'react-router-dom';
import { useRegistry } from './lib/registry';
import { SelectField } from './components/SelectField';
import Directory, { LaboratoryPhoto } from './pages/Directory';
import Instrument from './pages/Instrument';
import Grants from './pages/Grants';
import Custodian from './pages/Custodian';
import Finance from './pages/Finance';
import Committee from './pages/Committee';
import Sandbox from './pages/Sandbox';
import Policy from './pages/Policy';

const navigation = [
  { path: '/', label: 'Instruments', compact: 'Instruments', icon: Microscope },
  { path: '/grants', label: 'Grants & Ledger', compact: 'Grants', icon: WalletCards },
  { path: '/custodian', label: 'Facility Console', compact: 'Facility', icon: Settings2, role: 'custodian' },
  { path: '/finance', label: 'Finance Office', compact: 'Finance', icon: Landmark, role: 'finance' },
  { path: '/committee', label: 'Governance', icon: ClipboardList, role: 'committee', demoOnly: true },
  { path: '/sandbox', label: 'Refund sandbox', compact: 'Sandbox', icon: TestTubes, demoOnly: true },
  { path: '/policy', label: 'Policies', icon: BookOpenText },
];

export default function App() {
  const { data, session, error, refresh, switchSession, signOut } = useRegistry();
  const [switching, setSwitching] = useState(false);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const demoSandbox = session?.demo && pathname === '/sandbox';
  const current = navigation.find((item) => item.path === pathname)?.label ?? 'Instruments';

  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);

  const changeUser = async (id: string) => {
    setSwitching(true);
    await switchSession(id);
    setSwitching(false);
    navigate('/');
  };

  return <div className="workspace-layout">
    {data && <a href="#workspace" className="skip-link">Skip to content</a>}
    <aside className="workspace-rail">
      <Link className="brand" to="/" aria-label="CoreLab home">
        <span className="brand-mark" aria-hidden="true"><FlaskConical size={19} strokeWidth={2.25} /></span>
        <span>CoreLab<small>Research facilities</small></span>
      </Link>
      {data && <nav className="workspace-nav" aria-label="Primary">
        {navigation.filter((item) => (!item.role || item.role === data.user.role) && (!item.demoOnly || data.demo)).map(({ path, icon: Icon, label, compact }) =>
          <NavLink to={path} end={path !== '/'} key={path} aria-label={label} className={path === '/' && pathname.startsWith('/instruments/') ? 'instrument-section' : undefined}>
            <Icon size={18} aria-hidden="true" /><span className="nav-label">{label}</span><span className="nav-label-compact">{compact ?? label}</span>
          </NavLink>)}
      </nav>}
      {session?.demo && <div className="rail-footer"><span className="demo-light" /> Demo workspace</div>}
    </aside>
    <div className="workspace-content">
      <header className="workspace-bar">
        <span className="workspace-location">{demoSandbox ? 'Live sandbox' : data ? current : 'Research facilities'}</span>
        {demoSandbox && !data && <Link className="sandbox-home" to="/">Back to CoreLab</Link>}
        {session?.demo && (!demoSandbox || data) && <div className="account-switch">
          {session.user && <span className="account-avatar" aria-hidden="true">{session.user.initials}</span>}
          <SelectField label="Switch active persona" className="account-trigger" value={session.user?.id ?? ''} disabled={switching}
            placeholder="Choose demo account" onChange={(id) => void changeUser(id)}
            options={session.users.map((user) => ({ value: user.id, label: user.name, description: { researcher: 'Books instruments and submits samples', custodian: 'Manages facility equipment', finance: 'Reviews grant charges', committee: 'Reviews facility proposals' }[user.role] }))} />
        </div>}
        {data && !data.demo && <div className="account-switch">
          <span>{data.user.name}</span><button className="btn ghost small" onClick={() => void signOut()}>Sign out</button>
        </div>}
      </header>
      <div id="workspace" tabIndex={-1}>
        {error && <div className="app-shell"><div role="alert" className="state err">{error} <button className="linklike" onClick={() => void refresh()}>Retry</button></div></div>}
        {demoSandbox ? <Sandbox /> : data ? <Routes key={data.user.id}>
          <Route path="/" element={<Directory />} />
          <Route path="/instruments/:id" element={<Instrument key={pathname} />} />
          <Route path="/grants" element={<Grants />} />
          <Route path="/custodian" element={<Custodian />} />
          <Route path="/finance" element={<Finance />} />
          {data.demo && data.user.role === 'committee' && <Route path="/committee" element={<Committee />} />}
          <Route path="/policy" element={<Policy />} />
          <Route path="*" element={<main className="app-shell"><h1>Page not found</h1><Link to="/">Instrument directory</Link></main>} />
        </Routes> : <main className="app-shell">
          {session ? <section className="lab-hero lab-hero-login">
            <LaboratoryPhoto />
            <div className="lab-hero-content">
              <h1>{session.demo ? 'Explore CoreLab' : 'Sign in to CoreLab'}</h1>
              <p>{session.demo ? 'Try a reservation as a researcher, or switch accounts to review charges or manage a facility. All records and balances are simulated.' : 'Use your institutional account to access your research facilities.'}</p>
              {session.demo
                ? <div className="row"><button className="btn" disabled={switching} onClick={() => void changeUser('u1')}>Continue as researcher <ArrowUpRight size={17} aria-hidden="true" /></button><Link className="lab-sandbox-link" to="/sandbox">Run refund sandbox</Link></div>
                : <a className="btn" href="/api/session/login">Institutional sign-in <ArrowUpRight size={17} aria-hidden="true" /></a>}
            </div>
          </section> : !error && <p role="status">Loading CoreLab…</p>}
        </main>}
      </div>
    </div>
  </div>;
}
