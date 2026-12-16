import { AboutGroup } from '@/settings/about-group';
import { SettingsPage } from '@/settings/settings-ui';

export default function AboutScreen() {
  return (
    <SettingsPage title="About" testID="about-screen">
      <AboutGroup fullAddress />
    </SettingsPage>
  );
}
