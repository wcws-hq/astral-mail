/**
 * Where attachments come from: the Files picker, the photo library and the camera. A permission is only asked for when the
 * person chooses the camera, and a refusal comes back as a plain sentence, never as an error.
 */
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { fromDocument, fromImage, type PickedFile } from './attachments';

export type PickResult = { files: PickedFile[] } | { problem: string };

const NOTHING: PickResult = { files: [] };

const MEDIA = { mediaTypes: ['images', 'videos'] as ImagePicker.MediaType[], quality: 1 };

function fromImageResult(result: ImagePicker.ImagePickerResult): PickResult {
  if (result.canceled) return NOTHING;
  const now = Date.now();
  return { files: result.assets.map((asset, index) => fromImage(asset, now + index)) };
}

export async function pickDocuments(): Promise<PickResult> {
  try {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return NOTHING;
    return { files: result.assets.map(fromDocument) };
  } catch {
    return { problem: 'The files could not be opened. Try again.' };
  }
}

export async function pickFromLibrary(): Promise<PickResult> {
  try {
    return fromImageResult(await ImagePicker.launchImageLibraryAsync({ ...MEDIA, allowsMultipleSelection: true }));
  } catch {
    return { problem: 'The photo library could not be opened. Try again.' };
  }
}

export async function takePhoto(): Promise<PickResult> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      return {
        problem: permission.canAskAgain
          ? 'The camera was not allowed, so no photo was taken. You can try again and allow it.'
          : 'The camera is turned off for this app. Turn it on in your phone settings to take a photo.',
      };
    }
    return fromImageResult(await ImagePicker.launchCameraAsync(MEDIA));
  } catch {
    return { problem: 'The camera could not be opened. Try again.' };
  }
}
