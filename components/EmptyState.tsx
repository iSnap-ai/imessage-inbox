import styles from './Shell.module.css';
import ui from './ui.module.css';

export function EmptyState({ title, detail, action }: { title: string; detail?: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className={styles.empty}>
      <p style={{ margin: 0, fontWeight: 600 }}>{title}</p>
      {detail && <p style={{ margin: 0 }}>{detail}</p>}
      {action && (
        <button type="button" className={ui.button} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
