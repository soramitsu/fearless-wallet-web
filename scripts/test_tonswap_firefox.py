import unittest
from unittest.mock import Mock, call

from tonswap_firefox import enter_one_t3, ready_t3_field


class TestFirefoxAmount(unittest.TestCase):
    def setUp(self):
        self.driver = Mock()
        self.field = self.driver.find_element.return_value
        self.driver.switch_to.active_element = self.field
        self.value = ""
        self.field.get_property.side_effect = lambda key: self.value if key == "value" else False
        self.field.send_keys.side_effect = self.send

    def send(self, text):
        if text == "1":
            self.value = text

    def test_one_digit_and_tab_without_modifiers(self):
        enter_one_t3(self.driver)
        self.field.click.assert_called_once_with()
        self.assertEqual(self.field.send_keys.call_args_list, [call("1"), call("\ue004")])

    def test_never_overwrite_an_existing_amount(self):
        self.value = "1"
        with self.assertRaises(ValueError):
            enter_one_t3(self.driver)
        self.field.click.assert_not_called()

    def test_focus_is_required(self):
        self.driver.switch_to.active_element = None
        with self.assertRaises(RuntimeError):
            enter_one_t3(self.driver)
        self.field.send_keys.assert_not_called()

    def test_discarded_key_is_not_retyped(self):
        self.field.send_keys.side_effect = None
        with self.assertRaisesRegex(RuntimeError, "did not accept"):
            enter_one_t3(self.driver)
        self.field.send_keys.assert_called_once_with("1")

    def test_reject_an_edit_on_blur(self):
        def edit(text):
            self.value = "1" if text == "1" else "11"

        self.field.send_keys.side_effect = edit
        with self.assertRaisesRegex(RuntimeError, "after blur"):
            enter_one_t3(self.driver)

    def test_reject_replacement_field(self):
        self.driver.find_element.side_effect = [self.field, Mock()]
        with self.assertRaisesRegex(RuntimeError, "field changed"):
            enter_one_t3(self.driver)


class TestFirefoxReadiness(unittest.TestCase):
    def setUp(self):
        self.driver = Mock()
        self.field = Mock()
        self.state = dict(
            document=1, origin="https://test.tonswap.org", route="#/swap/t3/usdt",
            account="wallet", connected=True, balance="残高: 20", focused=True, field=self.field,
        )

    def read(self, **overrides):
        self.driver.execute_script.return_value = {**self.state, **overrides}
        return ready_t3_field(self.driver, 1, "wallet")

    def test_balance_alone_is_not_readiness(self):
        for pending in (dict(field=None), dict(balance="Balance: 120"), dict(balance=None),
                        dict(route="#/wallet"), dict(connected=False), dict(focused=False)):
            with self.subTest(pending=pending):
                self.assertIs(self.read(**pending), False)
        self.assertIs(self.read(), self.field)
        self.assertIs(self.read(balance="Balance: 20"), self.field)
        self.field.click.assert_not_called()
        self.field.send_keys.assert_not_called()

    def test_wrong_account_document_and_origin_stop_the_visit(self):
        for changed in (dict(account="other"), dict(document=2), dict(origin="https://example.com")):
            with self.subTest(changed=changed), self.assertRaises(RuntimeError):
                self.read(**changed)

    def test_detached_field_does_not_get_input(self):
        self.driver.execute_script.return_value = False
        with self.assertRaisesRegex(RuntimeError, "before entry"):
            enter_one_t3(self.driver, field=self.field)
        self.field.click.assert_not_called()
        self.field.send_keys.assert_not_called()


if __name__ == "__main__":
    unittest.main()
