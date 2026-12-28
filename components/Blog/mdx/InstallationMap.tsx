import { CENSUS_BOUNDARIES, CENSUS_PLACES, MAP_EDITION, installationMap } from '@/lib/blog/installation-map';
import styles from './InstallationMap.module.css';

// Server-rendered, including the location links. Native radios and CSS keep the map
// usable without hydration, third-party map tiles, location permission or cookies.
export default function InstallationMap({ state }: { state: string }) {
  const { locations, name, path } = installationMap(state);
  const id = `installations-${state}`;
  const map = { 'data-map-id': id, 'data-dataset-version': MAP_EDITION, 'data-map-surface': 'map' };
  const list = { ...map, 'data-map-surface': 'list' };
  const regions = ['All', ...new Set(locations.map(location => location.region))];

  return (
    <section className={styles.root} aria-labelledby={id} data-installation-map={state}>
      <h3 id={id}>Find a community in {name}</h3>
      <div className={styles.intro}>
        Dots mark nearby communities for selected installations. Choose a number to find its guide or
        official resource. Use official directions for arrival.
      </div>
      <fieldset {...map} data-map-owner="" className={styles.filters}>
        <legend>Show by region</legend>
        {regions.map(region => (
          <label key={region}>
            <input type="radio" name={`${id}-region`} value={region} defaultChecked={region === 'All'}
              data-map-action="filter" />
            <span>{region}</span>
          </label>
        ))}
      </fieldset>
      <div className={styles.layout}>
        <div {...map} className={styles.map}>
          <svg viewBox="0 0 320 320" width="320" height="320" aria-hidden="true" focusable="false">
            <path d={path} fill="#e2ecf6" stroke="#535c88" fillRule="evenodd" />
            {locations.map(({ id, label, point, region }) => point && (
              <g key={id} data-region={region}>
                <line x1={point.x} y1={point.y} x2={label[0]} y2={label[1]} stroke="#292f6c" strokeWidth="1.5" />
                <circle cx={point.x} cy={point.y} r="4" fill="#a91f23" stroke="#fff" strokeWidth="1.5" />
              </g>
            ))}
          </svg>
          {locations.map(location => location.point && (
            <a key={location.id} className={styles.pin}
              style={{ left: `${location.label[0] / 3.2}%`, top: `${location.label[1] / 3.2}%` }}
              title={`${location.city} · ${location.name}`}
              aria-label={`${location.number}. ${location.city}, ${location.name}`}
              href={`#${id}-${location.id}`}
              data-map-action="select" data-region={location.region} data-installation-id={location.id}>
              {location.number}
            </a>
          ))}
        </div>
        <div {...list} data-map-owner="" className={styles.list}>
          <div {...list} className={styles.label}>Communities and installations</div>
          <ol aria-label={`Selected installations in ${name}`}>
            {locations.map(location => (
              <li id={`${id}-${location.id}`} key={location.id} data-region={location.region} tabIndex={-1}>
                <span aria-hidden="true">{location.number}</span>
                <div>
                  <strong>{location.city}</strong> · {location.region}
                  <br />
                  <a href={location.source} data-map-action="select" data-installation-id={location.id}>
                    {location.name}
                  </a>
                  {location.guide && <> · <a href={location.href} data-map-action="select"
                    data-installation-id={location.id} aria-label={`PCS guide for ${location.name}`}>PCS guide</a></>}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
      <small>Map data from the U.S. Census Bureau · <a href={CENSUS_BOUNDARIES}>2024 boundaries</a> ·{' '}
        <a href={CENSUS_PLACES}>2025 places</a></small>
    </section>
  );
}
