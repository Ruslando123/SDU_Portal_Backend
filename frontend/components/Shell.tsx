'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import LoginForm from './LoginForm';
import { useSession } from './Session';
import { LanguageSwitch, useI18n } from '@/lib/i18n';
import { IconAttendance, IconBook, IconCalendar, IconCurriculum, IconFolder, IconGrades, IconHeart, IconHome, IconLogout, IconMail, IconSearch, IconSettings, IconShield, IconTranscript, IconUndo } from './Icons';

export default function Shell({ children }: { children: React.ReactNode }) {
  const { me, profile, displayName, loading, signOut, terms, term, setTermId } = useSession();
  const { t } = useI18n();
  const path = usePathname();

  if (loading) return <main className="center"><p className="loading">{t('common.loading')}</p></main>;
  if (!me) return <LoginForm />;

  const link = (href: string, label: string, active: boolean, icon: React.ReactNode) => (
    <Link href={href} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>{icon}<span>{label}</span></Link>
  );
  const soon = (label: string, icon: React.ReactNode) => (
    <span className="disabled" title={t('menu.soon')} aria-disabled="true">{icon}<span>{label}</span></span>
  );
  const name = displayName || (me.role === 'ADMIN' ? t('common.admin') : t('common.student'));

  return (
    <div className="app">
      <header className="topbar">
        <Link href="/student/home" className="brand">
          <span className="brand-mark">S</span>
          <span className="brand-text">
            <strong>{t('shell.brand')}</strong>
            <small>{t('shell.tagline')}</small>
          </span>
        </Link>
        <div className="spacer" />
        <LanguageSwitch />
        {terms.length > 0 && (
          <label className="termpick">
            <span className="muted small">{t('common.term')}</span>
            <select aria-label={t('common.term')} value={term?.id ?? ''} onChange={(e) => setTermId(e.target.value)}>
              {terms.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}
            </select>
          </label>
        )}
        <span className="divider" />
        <div className="who">
          <span className="avatar" aria-hidden="true">{name.slice(0, 1)}</span>
          <div className="who-text">
            <div><strong>{name}</strong></div>
            <div className="muted small">{me.role === 'ADMIN' ? t('common.admin') : profile?.studentNumber ? `${t('common.student')} · ${profile.studentNumber}` : t('common.student')}</div>
          </div>
        </div>
        <button onClick={() => void signOut()} title={t('common.signOut')}><IconLogout /><span>{t('common.signOut')}</span></button>
      </header>
      <div className="body">
        <nav className="menu" aria-label="Main menu">
          {link('/student/home', t('menu.home'), path.startsWith('/student/home'), <IconHome />)}
          <h4>{t('menu.ops')}</h4>
          {link('/student/curriculum', t('menu.curricula'), path.startsWith('/student/curriculum'), <IconCurriculum />)}
          {link('/student/transcript', t('menu.transcript'), path.startsWith('/student/transcript'), <IconTranscript />)}
          {link('/student/grades', t('menu.grades'), path.startsWith('/student/grades'), <IconGrades />)}
          {link('/student/schedule', t('menu.schedule'), path.startsWith('/student/schedule'), <IconCalendar />)}
          {link('/student/attendance', t('menu.attendance'), path.startsWith('/student/attendance'), <IconAttendance />)}
          {link('/student', t('menu.registration'), path === '/student' || path.startsWith('/student/courses'), <IconBook />)}
          {link('/student/browse', t('menu.browser'), path.startsWith('/student/browse'), <IconSearch />)}
          {soon(t('menu.wishlist'), <IconHeart />)}
          {link('/student/withdrawals', t('menu.withdrawals'), path.startsWith('/student/withdrawals'), <IconUndo />)}
          <h4>{t('menu.info')}</h4>
          {soon(t('menu.documents'), <IconFolder />)}
          {soon(t('menu.calendar'), <IconCalendar />)}
          <h4>{t('menu.services')}</h4>
          {soon(t('menu.messages'), <IconMail />)}
          {link('/student/demo', t('menu.demo'), path.startsWith('/student/demo'), <IconShield />)}
          <h4>{t('menu.profile')}</h4>
          {soon(t('menu.settings'), <IconSettings />)}
          <p className="side-note">{t('shell.note')}</p>
        </nav>
        <main>
          {me.role === 'ADMIN' && <div className="notice info">{t('shell.adminNotice')}</div>}
          {terms.length === 0 ? <div className="notice info">{t('shell.noTerms')}</div> : children}
        </main>
      </div>
    </div>
  );
}
