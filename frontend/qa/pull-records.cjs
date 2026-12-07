// Dispatch a single touch stream from the top of the record panel.
async function pullRecords(wrapper, distance = 110) {
  return wrapper.evaluate((element, down) => {
    for (let node = element; node; node = node.parentElement)
      node.scrollTop = 0;
    if (document.scrollingElement) document.scrollingElement.scrollTop = 0;

    function touchEvent(type, y) {
      const touch = new Touch({
        identifier: 1,
        target: element,
        clientX: 40,
        clientY: y,
      });
      return new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        touches: type === "touchend" ? [] : [touch],
        changedTouches: [touch],
      });
    }

    element.dispatchEvent(touchEvent("touchstart", 20));
    const consumed = !element.dispatchEvent(touchEvent("touchmove", 20 + down));
    element.dispatchEvent(touchEvent("touchend", 20 + down));
    return consumed;
  }, distance);
}

module.exports = { pullRecords };
