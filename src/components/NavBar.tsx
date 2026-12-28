'use client';

import { usePathname } from 'next/navigation';
import { signInWithPopup, GoogleAuthProvider } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { useAuth } from '@/components/AuthProvider';
import AccountMenu from '@/components/AccountMenu';

export default function NavBar() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const isWNBA = pathname?.startsWith('/wnba');
  const isNBA = pathname?.startsWith('/nba');
  const isNHL = pathname?.startsWith('/nhl');
  const isCBB = pathname?.startsWith('/cbb');
  const isTennis = pathname?.startsWith('/tennis');
  // Determine base paths based on current section
  const rankingsPath = isWNBA ? '/wnba/rankings' : isCBB ? '/cbb/rankings' : isNHL ? '/nhl/rankings' : isNBA ? '/nba/rankings' : '/rankings';
  const resultsPath = isTennis ? '/tennis#results' : isWNBA ? '/wnba/results' : isCBB ? '/cbb/results' : isNHL ? '/nhl/results' : isNBA ? '/nba/results' : '/results';
  const livePath = isTennis ? '/tennis#live' : isWNBA ? '/wnba/live' : isCBB ? '/cbb/live' : isNHL ? '/nhl/live' : isNBA ? '/nba/live' : '/nfl/live';
  const nflHomePath = user ? '/dashboard' : '/';

  // Active link styling
  const isActive = (path: string) => {
    if (path === '/') return pathname === '/';
    if (path === '/dashboard') return pathname === '/dashboard';
    if (path === '/nba') return pathname === '/nba';
    if (path === '/nba/live') return pathname === '/nba/live';
    if (path === '/nhl') return pathname === '/nhl';
    if (path === '/nhl/live') return pathname === '/nhl/live';
    if (path === '/nfl/live') return pathname === '/nfl/live';
    if (path === '/cbb') return pathname === '/cbb';
    if (path === '/cbb/live') return pathname === '/cbb/live';
    if (path === '/wnba') return pathname === '/wnba';
    if (path === '/wnba/live') return pathname === '/wnba/live';
    return pathname?.startsWith(path);
  };

  // Determine current sport for styling
  const currentSport: 'nfl' | 'nba' | 'nhl' | 'cbb' | 'wnba' | 'tennis' = isTennis ? 'tennis' : isWNBA ? 'wnba' : isCBB ? 'cbb' : isNHL ? 'nhl' : isNBA ? 'nba' : 'nfl';

  const getLinkClass = (path: string, sport: 'nfl' | 'nba' | 'nhl' | 'cbb' | 'wnba' | 'tennis' = 'nfl') => {
    const active = isActive(path);
    const baseClass = 'px-4 py-4 text-sm font-semibold transition-colors';
    if (sport === 'nba') {
      return `${baseClass} ${active ? 'text-orange-600 border-b-2 border-orange-500' : 'text-gray-700 hover:text-orange-600 hover:border-b-2 hover:border-orange-500'}`;
    }
    if (sport === 'wnba') {
      return `${baseClass} ${active ? 'text-pink-600 border-b-2 border-pink-500' : 'text-gray-700 hover:text-pink-600 hover:border-b-2 hover:border-pink-500'}`;
    }
    if (sport === 'nhl') {
      return `${baseClass} ${active ? 'text-blue-600 border-b-2 border-blue-500' : 'text-gray-700 hover:text-blue-600 hover:border-b-2 hover:border-blue-500'}`;
    }
    if (sport === 'cbb') {
      return `${baseClass} ${active ? 'text-purple-600 border-b-2 border-purple-500' : 'text-gray-700 hover:text-purple-600 hover:border-b-2 hover:border-purple-500'}`;
    }
    if (sport === 'tennis') {
      return `${baseClass} ${active ? 'text-emerald-700 border-b-2 border-emerald-600' : 'text-gray-700 hover:text-emerald-700 hover:border-b-2 hover:border-emerald-600'}`;
    }
    return `${baseClass} ${active ? 'text-red-700 border-b-2 border-red-600' : 'text-gray-700 hover:text-red-700 hover:border-b-2 hover:border-red-600'}`;
  };

  const getMobileLinkClass = (path: string, sport: 'nfl' | 'nba' | 'nhl' | 'cbb' | 'wnba' | 'tennis' = 'nfl') => {
    const active = isActive(path);
    const baseClass = 'flex-1 text-center py-2.5 text-xs font-semibold transition-colors';
    if (sport === 'nba') {
      return `${baseClass} ${active ? 'text-orange-600 bg-orange-50' : 'text-gray-700 hover:text-orange-600 hover:bg-gray-50'}`;
    }
    if (sport === 'wnba') {
      return `${baseClass} ${active ? 'text-pink-600 bg-pink-50' : 'text-gray-700 hover:text-pink-600 hover:bg-gray-50'}`;
    }
    if (sport === 'nhl') {
      return `${baseClass} ${active ? 'text-blue-600 bg-blue-50' : 'text-gray-700 hover:text-blue-600 hover:bg-gray-50'}`;
    }
    if (sport === 'cbb') {
      return `${baseClass} ${active ? 'text-purple-600 bg-purple-50' : 'text-gray-700 hover:text-purple-600 hover:bg-gray-50'}`;
    }
    if (sport === 'tennis') {
      return `${baseClass} ${active ? 'text-emerald-700 bg-emerald-50' : 'text-gray-700 hover:text-emerald-700 hover:bg-gray-50'}`;
    }
    return `${baseClass} ${active ? 'text-red-700 bg-red-50' : 'text-gray-700 hover:text-red-700 hover:bg-gray-50'}`;
  };

  const accentColor = isTennis ? 'bg-emerald-600' : isWNBA ? 'bg-pink-600' : isCBB ? 'bg-purple-600' : isNHL ? 'bg-blue-600' : isNBA ? 'bg-orange-500' : 'bg-red-600';
  const logoColor = isTennis ? 'bg-emerald-600' : isWNBA ? 'bg-pink-600' : isCBB ? 'bg-purple-600' : isNHL ? 'bg-blue-600' : isNBA ? 'bg-orange-500' : 'bg-red-600';

  return (
    <>
      {/* Top accent bar */}
      <div className={`h-1 ${accentColor}`} />

      {/* Main nav */}
      <nav className="bg-white border-b border-gray-200 shadow-sm">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-14">
            <div className="flex items-center gap-4 sm:gap-8 min-w-0">
              <a href={nflHomePath} className="flex items-center gap-2 min-w-0 sm:flex-shrink-0">
                <div className={`w-7 h-7 sm:w-8 sm:h-8 ${logoColor} rounded-lg flex items-center justify-center flex-shrink-0`}>
                  <span className="text-white font-bold text-xs sm:text-sm">PM</span>
                </div>
                <div className="flex flex-col min-w-0">
                  <span className="text-base sm:text-lg font-bold text-gray-900 leading-tight truncate">Prediction Matrix</span>
                  <span className="text-[8px] sm:text-[10px] text-gray-500 uppercase tracking-wider leading-tight hidden xs:block">
                    AI-Powered {isTennis ? 'Tennis' : isWNBA ? 'WNBA' : isCBB ? 'College Basketball' : isNHL ? 'NHL' : isNBA ? 'NBA' : 'NFL'} Predictions
                  </span>
                </div>
              </a>
              {!loading && user && (
                <div className="hidden sm:flex min-w-0 overflow-x-auto whitespace-nowrap">
                  <a href="/dashboard" className={getLinkClass('/dashboard', 'nfl')}>
                    NFL
                  </a>
                  <a href="/nba" className={getLinkClass('/nba', 'nba')}>
                    NBA
                  </a>
                  <a href="/nhl" className={getLinkClass('/nhl', 'nhl')}>
                    NHL
                  </a>
                  <a href="/cbb" className={getLinkClass('/cbb', 'cbb')}>
                    CBB
                  </a>
                  <a href="/wnba" className={getLinkClass('/wnba', 'wnba')}>
                    WNBA
                  </a>
                  <a href="/tennis" className={getLinkClass('/tennis', 'tennis')}>
                    Tennis
                  </a>
                  <a href="/props" className={getLinkClass('/props', 'nfl')}>
                    Props
                  </a>
                  <a href="/ev" className={getLinkClass('/ev', 'nfl')}>
                    EV
                  </a>
                  <a href={livePath} className={getLinkClass(livePath, currentSport)}>
                    Live
                  </a>
                  {!isTennis && <a href={rankingsPath} className={getLinkClass(rankingsPath, currentSport)}>
                    Rankings
                  </a>}
                  <a href={resultsPath} className={getLinkClass(resultsPath, currentSport)}>
                    Results
                  </a>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 sm:gap-4 pl-3 flex-shrink-0">
              <a href="/terminal" className="text-xs font-semibold text-gray-700 hover:text-gray-900">Research</a>
              {!loading && user && <a href={resultsPath} className="hidden lg:block text-xs text-gray-500">Edge unproven · Measured results</a>}
              {!loading && user ? (
                <AccountMenu />
              ) : (
                <button
                  onClick={() => auth && signInWithPopup(auth, new GoogleAuthProvider())}
                  className="text-xs sm:text-sm font-semibold text-gray-600 hover:text-gray-900"
                >
                  Sign in
                </button>
              )}
            </div>
          </div>
          {/* Mobile nav */}
          {!loading && user && (
            <div className="flex sm:hidden border-t border-gray-100 -mx-3 px-1">
              <a href="/dashboard" className={getMobileLinkClass('/dashboard', 'nfl')}>
                NFL
              </a>
              <a href="/nba" className={getMobileLinkClass('/nba', 'nba')}>
                NBA
              </a>
              <a href="/nhl" className={getMobileLinkClass('/nhl', 'nhl')}>
                NHL
              </a>
              <a href="/cbb" className={getMobileLinkClass('/cbb', 'cbb')}>
                CBB
              </a>
              <a href="/wnba" className={getMobileLinkClass('/wnba', 'wnba')}>
                WNBA
              </a>
              <a href="/tennis" className={getMobileLinkClass('/tennis', 'tennis')}>
                Tennis
              </a>
              <a href="/props" className={getMobileLinkClass('/props', 'nfl')}>
                Props
              </a>
              <a href="/ev" className={getMobileLinkClass('/ev', 'nfl')}>
                EV
              </a>
              <a href={livePath} className={getMobileLinkClass(livePath, currentSport)}>
                Live
              </a>
              {!isTennis && <a href={rankingsPath} className={getMobileLinkClass(rankingsPath, currentSport)}>
                Rankings
              </a>}
              <a href={resultsPath} className={getMobileLinkClass(resultsPath, currentSport)}>
                Results
              </a>
            </div>
          )}
        </div>
      </nav>
    </>
  );
}
