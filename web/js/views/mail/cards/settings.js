/** The reader's choice about pictures in cards (settings.AstralMail.cards.images, off by default). */
import { getAstralSetting, setAstralSetting } from '../../../core/astral-settings.js';

const IMAGES_PATH = 'cards.images';

/** Whether card pictures load even when the message's own remote images are blocked. */
export const cardImagesEnabled = () => getAstralSetting(IMAGES_PATH, false) === true;
export const setCardImages = (enabled) => setAstralSetting(IMAGES_PATH, enabled === true);
