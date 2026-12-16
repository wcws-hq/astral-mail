import { render, screen } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import { router } from 'expo-router';
import { Linking } from 'react-native';
import { MessageBody, followLink } from './message-body';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'dismiss' })) }));
jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { WebView: (props: Record<string, unknown>) => <View testID={String(props.testID)} {...props} /> };
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
});

describe('followLink', () => {
  it('lets the page load itself', () => {
    expect(followLink({ url: 'about:blank', isTopFrame: true })).toBe(true);
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  });

  it('opens web links in the in-app browser and keeps the page where it is', () => {
    expect(followLink({ url: 'https://example.com/x', isTopFrame: true })).toBe(false);
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://example.com/x');
  });

  it('opens mailto links in the composer', () => {
    expect(followLink({ url: 'mailto:dana@example.test?subject=Hi', isTopFrame: true })).toBe(false);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'new', to: 'dana@example.test', subject: 'Hi' },
    });
  });

  it('hands telephone numbers to the phone', () => {
    expect(followLink({ url: 'tel:+15550100', isTopFrame: true })).toBe(false);
    expect(Linking.openURL).toHaveBeenCalledWith('tel:+15550100');
  });

  it('refuses anything else without opening it', () => {
    expect(followLink({ url: 'javascript:alert(1)', isTopFrame: true })).toBe(false);
    expect(followLink({ url: 'file:///etc/passwd', isTopFrame: true })).toBe(false);
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(Linking.openURL).not.toHaveBeenCalled();
  });
});

describe('MessageBody', () => {
  it('hands every navigation to followLink instead of the system, with the whole origin list open', async () => {
    await render(<MessageBody html="<p>x</p>" empty={false} paper />);
    const page = screen.getByTestId('message-body');
    expect(page.props.originWhitelist).toEqual(['*']);
    expect(page.props.onShouldStartLoadWithRequest).toBe(followLink);
    expect(page.props.source).toEqual({ html: '<p>x</p>', baseUrl: 'about:blank' });
  });

  it('sits on white for HTML mail and on the app background for plain text', async () => {
    const view = await render(<MessageBody html="<p>x</p>" empty={false} paper />);
    expect(screen.getByTestId('message-body').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ backgroundColor: '#ffffff' })]),
    );
    await view.rerender(<MessageBody html="<p>x</p>" empty={false} paper={false} />);
    expect(screen.getByTestId('message-body').props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ backgroundColor: '#141415' })]),
    );
  });
});
