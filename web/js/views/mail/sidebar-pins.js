/** Which folders stay at the top of the sidebar while the list scrolls, and when the line under them shows. */
const PINNED_TYPES = ['inbox', 'sent', 'trash'];
/** The pinned block counts as stuck when it is within this many pixels of the top of the scrolling area. */
const STUCK_TOLERANCE = 1;

/** The account's Inbox, Sent and Trash (SOGo's Deleted Items) top-level folders, in that order, when it has them. */
export function pinnedFolders(roots) {
  return PINNED_TYPES.map((type) => roots.find((node) => node.type === type)).filter(Boolean);
}

/**
 * Whether the line under the pinned block shows: only once the block has reached the top of the scrolling area, which is when
 * the rows below it begin to slide under it. Both numbers are viewport tops from getBoundingClientRect.
 */
export function separatorVisible(pinnedTop, scrollerTop) {
  return pinnedTop - scrollerTop <= STUCK_TOLERANCE;
}
