import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import { getStateDisplayName } from '@/lib/blog/state';
import styles from './BuyerLinks.module.css';

type Props = { states: string[]; slug: string };
const labels = {agent:'Browse agents', lender:'Browse VA lenders'};

export default function BuyerLinks({states, slug}: Props) {
  const [first] = states;
  if (!first) return null;
  const multiple = states.length > 1;
  return (
    <section id="buyer-help" className={styles.help} aria-labelledby="buyer-heading">
      <h2 id="buyer-heading">{multiple ? 'Where are you planning to buy?' : 'Buying a home in ' + getStateDisplayName(first) + '?'}</h2>
      <p>{multiple ? 'Choose the state where the home is located, even if your duty station is across the state line.' : 'Compare local agents or talk with a lender about financing your move.'}</p>
      {states.map(state => (
        <div className={styles.row} key={state}>
          {multiple && <strong>{getStateDisplayName(state)}</strong>}
          {(['agent','lender'] as const).map(role => (
            <TrackedCtaLink key={role} href={'/' + state + '#' + role + 's'} data-destination-role={role}
              aria-label={labels[role] + ' in ' + getStateDisplayName(state)}
              cta={{ctaId: 'buyer_directory_' + role, ctaPosition:'article_lookup', ctaComponent:'buyer_links',
                ctaIntent:'contact_' + role, pageType:'blog_post', contentSlug:slug, stateSlug:state, partnerType:role}}>
              {labels[role]}
            </TrackedCtaLink>
          ))}
        </div>
      ))}
    </section>
  );
}
