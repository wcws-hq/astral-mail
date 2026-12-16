import * as WebBrowser from 'expo-web-browser';
import { router } from 'expo-router';
import { Linking, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Skeleton, Text, toastError } from '@/ui';
import { decideNavigation } from './links';

/** Carries out what decideNavigation chose for a tap inside the page. Returns whether the page may load it. */
export function followLink(request: Pick<ShouldStartLoadRequest, 'url' | 'isTopFrame'>): boolean {
  const decision = decideNavigation(request);
  switch (decision.kind) {
    case 'allow':
      return true;
    case 'browser':
      WebBrowser.openBrowserAsync(decision.url).catch(() => {
        toastError('The link could not be opened.');
      });
      return false;
    case 'compose':
      router.push({ pathname: '/compose', params: { ...decision.params } });
      return false;
    case 'phone':
      Linking.openURL(decision.url).catch(() => {
        toastError('The number could not be opened.');
      });
      return false;
    case 'block':
      return false;
  }
}

interface MessageBodyProps {
  /** The complete page, or null while it is being prepared. */
  html: string | null;
  empty: boolean;
  /** The page's own background: white paper for HTML mail, the app background for plain text. */
  paper: boolean;
}

/**
 * The message page. It is a WebView with JavaScript off, no file or storage access and no cache. `originWhitelist` is open
 * on purpose: react-native-webview hands every address outside the list to the system (Linking) before the
 * onShouldStartLoadWithRequest below is asked, which would skip the choices made in links.ts. Instead that handler
 * refuses every navigation except the page itself, and sends the taps where they belong.
 */
export function MessageBody({ html, empty, paper }: MessageBodyProps) {
  const { palette } = useTheme();
  if (empty) {
    return (
      <View style={styles.note}>
        <Text color="text2">This message has no text content.</Text>
      </View>
    );
  }
  if (html === null) {
    return (
      <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Loading message">
        <Skeleton width="40%" />
        <Skeleton />
        <Skeleton width="85%" />
        <Skeleton width="60%" />
      </View>
    );
  }
  return (
    <WebView
      testID="message-body"
      accessibilityLabel="Message content"
      source={{ html, baseUrl: 'about:blank' }}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={followLink}
      javaScriptEnabled={false}
      domStorageEnabled={false}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      geolocationEnabled={false}
      setSupportMultipleWindows={false}
      mixedContentMode="never"
      allowsLinkPreview={false}
      allowsInlineMediaPlayback={false}
      mediaPlaybackRequiresUserAction
      incognito
      cacheEnabled={false}
      textZoom={100}
      nestedScrollEnabled
      style={[styles.web, { backgroundColor: paper ? '#ffffff' : palette.bg }]}
    />
  );
}

const styles = StyleSheet.create({
  web: { flex: 1 },
  note: { padding: space[4] },
  loading: { padding: space[4], gap: space[3] },
});
