"""One-shot WebDriver input for an already connected, headed TONSwap test."""

from decimal import Decimal, InvalidOperation


def ready_t3_field(driver, document, account, *, observe=None):
    """A passive WebDriver wait condition for the connected 20 T3 fixture.

    Finish the chain snapshot before navigating to the swap. Read the balance,
    account and field together on the original page. Never type while polling.
    """
    state = driver.execute_script("""
        const text = id => document.querySelector('[data-testid="' + id + '"]')?.innerText.trim();
        const inputs = document.querySelectorAll('[data-testid=spot-pay-card] input#swap-pay-amount');
        const field = inputs.length === 1 ? inputs[0] : null;
        return {
            document: performance.timeOrigin, origin: location.origin, route: location.hash,
            connected: !!document.querySelector('[data-testid=wallet-control][data-state=connected]'),
            account: text('wallet-control-address'), balance: text('spot-pay-balance'),
            focused: document.visibilityState === 'visible' && document.hasFocus(),
            inputs: inputs.length, discovering: !!document.querySelector('[data-testid=spot-discovering]'),
            unavailable: !!document.querySelector('[data-testid=spot-no-markets]'),
            field: field && !field.disabled && !field.readOnly && field.getClientRects().length ? field : null
        };
    """)
    field = state.pop("field")
    if observe is not None:
        observe(state)
    if state["document"] != document or state["origin"] != "https://test.tonswap.org":
        raise RuntimeError("TONSwap document changed")
    if state["route"] != "#/swap/t3/usdt" or not state["focused"] or not state["connected"]:
        return False
    if not state["account"] or not state["balance"] or field is None:
        return False
    if state["account"] != account:
        raise RuntimeError("Connected TONSwap account changed")
    # The label is localized, for example “Balance: 20” or “残高: 20”.
    if state["balance"].split()[-1] != "20":
        return False
    return field


def enter_one_t3(driver, *, field=None):
    """Type once into the empty payment field and check the accepted value.

    The caller verifies the market and session before this step. The caller
    must still check the live quote and review before approving a transaction.
    """
    if field is None:
        field = driver.find_element("id", "swap-pay-amount")
    elif not driver.execute_script("return arguments[0] === document.getElementById('swap-pay-amount')", field):
        raise RuntimeError("T3 amount field changed before entry")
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
