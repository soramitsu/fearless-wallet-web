"""One-shot WebDriver input for an already connected, headed TONSwap test."""

from decimal import Decimal, InvalidOperation


def enter_one_t3(driver):
    """Type once into the empty payment field and check the accepted value.

    The caller verifies the market and session before this step. The caller
    must still check the live quote and review before approving a transaction.
    """
    field = driver.find_element("id", "swap-pay-amount")
    if not field.is_displayed() or not field.is_enabled() or field.get_property("readOnly"):
        raise ValueError("Expected an editable T3 amount")
    if field.get_property("value") != "":
        raise ValueError("Refusing to replace an existing quote")

    field.click()
    if driver.switch_to.active_element != field:
        raise RuntimeError("T3 amount did not receive focus")

    # A modifier chord can be consumed by Firefox's tab shortcuts on macOS.
    # The field is already empty. Send one plain digit, then blur separately.
    field.send_keys("1")
    if field.get_property("value") != "1":
        raise RuntimeError("Firefox did not accept the amount")
    field.send_keys("\ue004")  # WebDriver Tab
    if driver.find_element("id", "swap-pay-amount") != field:
        raise RuntimeError("T3 amount field changed during entry")
    try:
        value = Decimal(field.get_property("value"))
    except (InvalidOperation, TypeError) as error:
        raise RuntimeError("Invalid T3 amount after blur") from error
    if not value.is_finite() or value != 1:
        raise RuntimeError("T3 amount changed after blur")
